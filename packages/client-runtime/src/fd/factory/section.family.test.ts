import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import {
  type FactoryDelivery,
  FactoryDelivery as FactoryDeliverySchema,
  FactoryDeliveryId,
} from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import * as Schema from "effect/Schema";

import { FACTORY_CANCEL_TEXT, factoryDeliveryFamily, factoryDeliveryView } from "./section.ts";

const environmentId = EnvironmentId.make("env-1");
const itemRef = {
  sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
  itemId: WorkItemId.make("fd-7k3qa2"),
};
const decodeDelivery = Schema.decodeUnknownSync(FactoryDeliverySchema);
const PARENT = FactoryDeliveryId.make("parent-1");
const CHILDREN = [FactoryDeliveryId.make("child-1"), FactoryDeliveryId.make("child-2")];

const delivery = (overrides: Partial<FactoryDelivery> = {}): FactoryDelivery => ({
  deliveryId: FactoryDeliveryId.make("d1"),
  projectId: ProjectId.make("p1"),
  itemRef,
  childIds: [],
  status: "running",
  rounds: { fix: 0, review: 0 },
  threads: {},
  receipts: [],
  reviews: [],
  stageRuns: [],
  createdAt: "2026-10-25T09:00:00.000Z",
  updatedAt: "2026-10-25T09:00:00.000Z",
  ...overrides,
});

const familyShown = (overrides: Partial<FactoryDelivery>) =>
  factoryDeliveryView({
    environmentId,
    itemRef,
    supported: true,
    connected: true,
    deliveries: [delivery(overrides)],
    permitted: { stop: true, resume: true, cancel: true },
  })?.family;

describe("a delivery's family", () => {
  it("is single for a delivery on its own, as every server from before planning sends it", () => {
    const older = decodeDelivery({
      deliveryId: "d1",
      projectId: "p1",
      itemRef,
      childIds: [],
      status: "running",
      rounds: { fix: 0, review: 0 },
      threads: {},
      receipts: [],
      reviews: [],
      createdAt: "2026-10-25T09:00:00.000Z",
      updatedAt: "2026-10-25T09:00:00.000Z",
    });
    expect(factoryDeliveryFamily(older)).toBe("single");
    expect(familyShown({})).toBe("single");
    // A parent still planning has no child deliveries yet, so cancelling it ends it alone.
    expect(familyShown({ status: "waiting", stage: { name: "approve_plan", kind: "gate" } })).toBe(
      "single",
    );
  });

  it("is parent once an approved plan gave it child deliveries, and child for each of them", () => {
    expect(familyShown({ childIds: CHILDREN })).toBe("parent");
    expect(familyShown({ parentId: PARENT })).toBe("child");
  });
});

describe("a parent's child rollup", () => {
  const FIVE = ["c1", "c2", "c3", "c4", "c5"].map((id) => FactoryDeliveryId.make(id));
  const child = (index: number, status: FactoryDelivery["status"]) =>
    delivery({
      deliveryId: FactoryDeliveryId.make(`c${index + 1}`),
      itemRef: { ...itemRef, itemId: WorkItemId.make(`fd-child${index}`) },
      parentId: FactoryDeliveryId.make("d1"),
      status,
    });
  const view = (
    parent: Partial<FactoryDelivery>,
    children: ReadonlyArray<FactoryDelivery["status"] | undefined>,
  ) =>
    factoryDeliveryView({
      environmentId,
      itemRef,
      supported: true,
      connected: true,
      deliveries: [
        delivery({ childIds: FIVE, ...parent }),
        ...children.flatMap((status, index) =>
          status === undefined ? [] : [child(index, status)],
        ),
      ],
      permitted: { stop: true, resume: true, cancel: true },
    });
  const rollup = (...args: Parameters<typeof view>) => view(...args)?.childRollup;

  it.each([
    [
      "children running",
      {},
      ["approved", "approved", "running", "queued", "queued"],
      "2 of 5 children approved, 1 running",
    ],
    [
      "a blocked child, named over a running one",
      {},
      ["approved", "approved", "approved", "blocked", "queued"],
      "3 of 5 children approved, 1 blocked",
    ],
    [
      "a waiting child",
      {},
      ["approved", "waiting", "queued", "queued", "queued"],
      "1 of 5 children approved, 1 waiting",
    ],
    [
      "all approved, integrating",
      { status: "pr_open" },
      ["approved", "approved", "approved", "approved", "approved"],
      "5 of 5 children approved",
    ],
    [
      "the parent merged",
      { status: "done" },
      ["done", "done", "done", "done", "done"],
      "5 of 5 children merged",
    ],
    [
      "the parent merged, children still catching up",
      { status: "done" },
      ["done", "done", "approved", "approved", "approved"],
      "5 of 5 children merged",
    ],
    [
      "the parent cancelled",
      { status: "cancelled" },
      ["cancelled", "cancelled", "cancelled", "cancelled", "cancelled"],
      undefined,
    ],
    ["a child not listed", {}, ["approved", "approved", undefined, "queued", "queued"], undefined],
    ["a parent still planning", { childIds: [], status: "waiting" }, [], undefined],
  ] as const)("%s", (_case, parent, children, line) => {
    expect(rollup(parent, children)).toBe(line);
  });

  it("asks for the owner while the running parent's child is blocked, and not otherwise", () => {
    const blocked = view({}, ["approved", "approved", "blocked", "queued", "queued"]);
    expect(blocked?.nextAction).toMatchObject({
      title: "Waiting on a blocked child",
      forYou: true,
    });
    const running = view({}, ["approved", "approved", "running", "queued", "queued"]);
    expect(running?.nextAction).toMatchObject({ title: "Factory is working", forYou: false });
  });
});

describe("FACTORY_CANCEL_TEXT", () => {
  it("keeps the wording of a delivery on its own", () => {
    expect(FACTORY_CANCEL_TEXT.single).toBe(
      "Its agents stop what they are working on and the delivery ends. Its branch and commits stay, and Factory pushes the branch to its remote. Its worktree is removed once every commit is on the remote, nothing is uncommitted and no thread is working in it. Delivering the item again starts on a new branch.",
    );
  });

  it("says what else a parent's or a child's cancel ends", () => {
    expect(FACTORY_CANCEL_TEXT.parent).toContain(
      "and so does each of its child deliveries not yet approved",
    );
    expect(FACTORY_CANCEL_TEXT.child).toContain(
      "Cancelling it ends it, its parent and each of the parent's other child deliveries not yet approved",
    );
    for (const text of [FACTORY_CANCEL_TEXT.parent, FACTORY_CANCEL_TEXT.child]) {
      expect(text).toContain("Approved children keep their approval.");
    }
    expect(FACTORY_CANCEL_TEXT.child).toContain("shared branch and commits stay");
  });

  it("says the branch is pushed and when the worktree is removed, never that it stays", () => {
    for (const text of Object.values(FACTORY_CANCEL_TEXT)) {
      expect(text).toMatch(/branch and commits stay/);
      expect(text).toMatch(/Factory pushes the (shared )?branch to its remote\./);
      expect(text).toContain(
        "worktree is removed once every commit is on the remote, nothing is uncommitted and no thread is working in it.",
      );
      expect(text).not.toMatch(/worktree and commits stay/);
    }
  });
});

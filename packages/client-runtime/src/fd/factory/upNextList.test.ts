import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  FACTORY_AUTOPILOT_LABEL,
  type FactoryDelivery,
  type FactoryNextStatus,
} from "@t3tools/contracts/fd/factory";
import {
  WorkItemId,
  type WorkItemSummary,
  type WorkSource,
  WorkSourceId,
} from "@t3tools/contracts/fd/work-management";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { afterEach, describe, expect, it } from "vite-plus/test";

import type { WorkPagedListInput, WorkPagedSource } from "../work-management/index.ts";
import { createFactoryUpNextAtoms } from "./upNextList.ts";

const environmentId = EnvironmentId.make("env-a");
const projectId = ProjectId.make("project-a");
const sourceId = WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4");
const source = {
  sourceId,
  kind: "markdown",
  config: { kind: "markdown" },
} as unknown as WorkSource;

const brokenSourceId = WorkSourceId.make("0a1b2c3d-4e5f-4a6b-9c8d-7e6f5a4b3c2d");
const brokenSource = { ...source, sourceId: brokenSourceId } as WorkSource;

const item = (key: string, overrides: Partial<WorkItemSummary> = {}): WorkItemSummary => ({
  ref: { sourceId, itemId: WorkItemId.make(`id-${key}`) },
  kind: "markdown",
  key,
  title: `Item ${key}`,
  status: "todo",
  nativeStatus: null,
  blocked: false,
  priority: null,
  labels: [FACTORY_AUTOPILOT_LABEL],
  assignee: null,
  parent: null,
  blockedBy: [],
  url: null,
  updatedAt: null,
  createdAt: "2026-12-01T09:00:00.000Z",
  revision: "r1",
  invalid: null,
  ...overrides,
});

const registries: Array<AtomRegistry.AtomRegistry> = [];
afterEach(() => {
  for (const registry of registries.splice(0)) registry.dispose();
});

const harness = (
  start: "owner" | "automatic",
  items: ReadonlyArray<WorkItemSummary>,
  nextStatus: FactoryNextStatus | null = null,
  shownSource: WorkSource = source,
  /** Items of a second source whose page failed, still holding what it last read. */
  failing?: ReadonlyArray<WorkItemSummary>,
) => {
  const listed: Array<WorkPagedListInput> = [];
  const upNext = createFactoryUpNextAtoms({
    settings: () => Atom.make(AsyncResult.success({ pipeline: { start } })),
    sources: () =>
      Atom.make(
        AsyncResult.success({
          sources: failing === undefined ? [shownSource] : [shownSource, brokenSource],
        }),
      ),
    deliveries: () =>
      Atom.make(AsyncResult.success({ deliveries: [] as ReadonlyArray<FactoryDelivery> })),
    nextStatus: () => Atom.make(AsyncResult.success(nextStatus)),
    pagedList: (input) => {
      listed.push(input);
      return Atom.make((): ReadonlyArray<WorkPagedSource> => [
        {
          sourceId,
          pages: {
            items,
            nextCursor: null,
            waiting: false,
            failed: false,
            stale: false,
            updatedAt: 0,
            total: null,
          },
        },
        ...(failing === undefined
          ? []
          : [
              {
                sourceId: brokenSourceId,
                pages: {
                  items: failing,
                  nextCursor: "next",
                  waiting: false,
                  failed: true,
                  stale: false,
                  updatedAt: 0,
                  total: null,
                },
              },
            ]),
      ]);
    },
  });
  const registry = AtomRegistry.make();
  registries.push(registry);
  return { read: () => registry.get(upNext([{ environmentId, projectId }])), listed };
};

describe("createFactoryUpNextAtoms", () => {
  it("lists only the items in the source's pickup status once it names one", () => {
    const picking = {
      ...source,
      config: { kind: "markdown", pickupStatus: "ready" },
    } as unknown as WorkSource;
    const { read } = harness(
      "automatic",
      [item("fd-1", { nativeStatus: { id: "ready", name: "Ready" } }), item("fd-2")],
      null,
      picking,
    );
    expect(read()[0]?.rows.map((row) => row.item.key)).toEqual(["fd-1"]);
  });

  it("keeps a queue whose Start is set to You, in the order Factory starts it", () => {
    const { read, listed } = harness("owner", [
      item("fd-3", { blocked: true }),
      item("fd-2", { priority: "high" }),
      item("fd-1"),
    ]);

    const [list] = read();
    expect(list?.start).toBe("owner");
    expect(list?.rows.map((row) => row.item.key)).toEqual(["fd-2", "fd-1", "fd-3"]);
    expect(list?.more).toBe(false);
    expect(listed[0]).toMatchObject({ statuses: ["todo"], labels: [FACTORY_AUTOPILOT_LABEL] });
  });

  it("lists an item Factory put last for overlapping files after the ones it would start first", () => {
    const first = item("fd-1", { createdAt: "2026-11-01T09:00:00.000Z" });
    const { read } = harness("automatic", [item("fd-2"), first], {
      attempt: { type: "nothing_ready", incomplete: false },
      finishedAt: "2026-12-12T09:00:00.000Z",
      overlapping: [first.ref],
    });

    expect(read()[0]?.rows.map((row) => row.item.key)).toEqual(["fd-2", "fd-1"]);
  });

  it("starts an item a queued high item waits on first and names the high item as why", () => {
    const { read } = harness("automatic", [
      item("fd-medium", { priority: "medium", createdAt: "2026-11-01T09:00:00.000Z" }),
      item("fd-low", { priority: "low" }),
      item("fd-high", {
        priority: "high",
        blocked: true,
        blockedBy: [WorkItemId.make("id-fd-low")],
      }),
    ]);

    expect(read()[0]?.rows.map((row) => [row.item.key, row.before])).toEqual([
      ["fd-low", "fd-high"],
      ["fd-medium", undefined],
      ["fd-high", undefined],
    ]);
  });

  it("leaves out a project with nothing queued", () => {
    const { read } = harness("automatic", []);

    expect(read()).toEqual([]);
  });

  it("keeps the rows of a readable source when another source's page fails", () => {
    const stale = item("fd-old", {
      ref: { sourceId: brokenSourceId, itemId: WorkItemId.make("x") },
    });
    const { read } = harness("automatic", [item("fd-1")], null, source, [stale]);

    const [list] = read();
    expect(list?.rows.map((row) => row.item.key)).toEqual(["fd-1"]);
    expect(list?.unread).toBe(true);
    expect(list?.more).toBe(false);
  });

  it("keeps a list with no rows while a failed source may hold queued items and Factory says why", () => {
    const incomplete: FactoryNextStatus = {
      attempt: { type: "nothing_ready", incomplete: true },
      finishedAt: "2026-12-12T09:00:00.000Z",
    };
    const [list] = harness("automatic", [], incomplete).read();
    expect(list?.rows).toEqual([]);
    expect(list?.unread).toBe(true);

    // Factory read everything and found nothing Ready: nothing is said, so nothing is kept.
    const complete: FactoryNextStatus = {
      attempt: { type: "nothing_ready", incomplete: false },
      finishedAt: "2026-12-12T09:00:00.000Z",
    };
    expect(harness("automatic", [], complete, source, []).read()).toEqual([]);
    expect(harness("automatic", [], null, source, []).read()).toEqual([]);
  });
});

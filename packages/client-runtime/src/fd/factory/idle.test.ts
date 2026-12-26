import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { FACTORY_NEEDS_OWNER_LABEL } from "@t3tools/contracts/fd/factory";
import { type WorkSource, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { afterEach, describe, expect, it } from "vite-plus/test";

import type { WorkPagedListInput, WorkSourcePages } from "../work-management/index.ts";
import { createFactoryIdleAtoms, factoryIdleCounts, factoryIdleReason } from "./idle.ts";

const environmentId = EnvironmentId.make("env-a");
const projectId = ProjectId.make("project-a");
const sourceId = WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4");

const open = (blocked: boolean, labels: ReadonlyArray<string> = []) => ({ blocked, labels });
const page = (
  items: ReadonlyArray<ReturnType<typeof open>>,
  overrides: Partial<WorkSourcePages> = {},
) =>
  ({
    items,
    nextCursor: null,
    waiting: false,
    failed: false,
    stale: false,
    updatedAt: 0,
    total: null,
    ...overrides,
  }) as unknown as WorkSourcePages;

const registries: Array<AtomRegistry.AtomRegistry> = [];
afterEach(() => {
  for (const registry of registries.splice(0)) registry.dispose();
});

describe("factoryIdleCounts", () => {
  it("counts blocked items as waiting on another item, needs-owner ones as waiting on you", () => {
    expect(
      factoryIdleCounts([
        page([
          open(true),
          open(true, [FACTORY_NEEDS_OWNER_LABEL]),
          open(false, [FACTORY_NEEDS_OWNER_LABEL]),
          open(false),
        ]),
      ]),
    ).toEqual({ open: 4, more: false, waitOnItem: 2, waitOnOwner: 1 });
  });

  it("takes a source's total for the open count, and marks a further page without one", () => {
    expect(factoryIdleCounts([page([open(false)], { total: 11 })]).open).toBe(11);
    expect(factoryIdleCounts([page([open(false)], { nextCursor: "c2" })]).more).toBe(true);
  });
});

describe("factoryIdleReason", () => {
  it("says how many are open, none queued, and what they wait on, leaving out zero parts", () => {
    expect(factoryIdleReason({ open: 11, more: false, waitOnItem: 5, waitOnOwner: 0 })).toBe(
      "11 open, none queued: 5 wait on another item.",
    );
    expect(factoryIdleReason({ open: 3, more: false, waitOnItem: 1, waitOnOwner: 2 })).toBe(
      "3 open, none queued: 1 waits on another item, 2 wait on you.",
    );
    expect(factoryIdleReason({ open: 50, more: true, waitOnItem: 0, waitOnOwner: 0 })).toBe(
      "50+ open, none queued.",
    );
  });

  it("says nothing with nothing open or the counts unread", () => {
    expect(factoryIdleReason({ open: 0, more: false, waitOnItem: 0, waitOnOwner: 0 })).toBeNull();
    expect(factoryIdleReason(null)).toBeNull();
  });
});

describe("createFactoryIdleAtoms", () => {
  const harness = (pages: WorkSourcePages) => {
    const listed: Array<WorkPagedListInput> = [];
    const idle = createFactoryIdleAtoms({
      sources: () =>
        Atom.make(
          AsyncResult.success({
            sources: [{ sourceId, kind: "markdown" } as unknown as WorkSource],
          }),
        ),
      pagedList: (input) => {
        listed.push(input);
        return Atom.make(() => [{ sourceId, pages }]);
      },
    });
    const registry = AtomRegistry.make();
    registries.push(registry);
    return { read: () => registry.get(idle([{ environmentId, projectId }])), listed };
  };

  it("reads the first page of the project's open items", () => {
    const { read, listed } = harness(page([open(true), open(false)]));
    expect(read()).toEqual({ open: 2, more: false, waitOnItem: 1, waitOnOwner: 0 });
    expect(listed[0]).toMatchObject({ statuses: ["todo", "in_progress"], pageCount: 1 });
  });

  it("counts nothing while the first read is out or after it failed", () => {
    expect(harness(page([], { waiting: true })).read()).toBeNull();
    expect(harness(page([open(true)], { failed: true })).read()).toBeNull();
  });
});

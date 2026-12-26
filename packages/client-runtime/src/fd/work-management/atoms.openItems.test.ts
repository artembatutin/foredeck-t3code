import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WorkItemId, WorkSourceId, type WorkOpenItem } from "@t3tools/contracts/fd/work-management";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { EnvironmentRegistry } from "../../connection/registry.ts";

const server = vi.hoisted(() => ({
  reads: 0,
  items: [] as Array<WorkOpenItem>,
}));

// Each source's open items as the server answers them now; a read counts once it is asked.
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the seam is a module import the atoms own
vi.mock("../../state/runtime.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../state/runtime.ts")>();
  const { Atom, AsyncResult } = await import("effect/reactivity");
  return {
    ...original,
    createEnvironmentRpcQueryAtomFamily: (_runtime: unknown, options: { tag: string }) => {
      const family = Atom.family((sourceId: string) =>
        Atom.make(() => {
          if (options.tag !== "work.items.open") return AsyncResult.initial();
          server.reads += 1;
          return AsyncResult.success({
            items: server.items.filter((item) => item.ref.sourceId === sourceId),
            more: false,
          });
        }),
      );
      return ({ input }: { input: { sourceId: string } }) => family(input.sourceId);
    },
    createEnvironmentRpcSubscriptionAtomFamily: () => () => Atom.make(AsyncResult.initial()),
  };
});

const { createWorkEnvironmentAtoms } = await import("./atoms.ts");

const sourceId = WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4");
const environmentId = EnvironmentId.make("target");
const todo: WorkOpenItem = {
  ref: { sourceId, itemId: WorkItemId.make("1") },
  status: "todo",
  labels: [],
};

let registry: AtomRegistry.AtomRegistry | undefined;
afterEach(() => {
  registry?.dispose();
  server.reads = 0;
  server.items = [];
});

describe("a project's open items", () => {
  it("re-reads its sources when refreshed, so a closed item leaves the counts", () => {
    registry = AtomRegistry.make();
    server.items = [todo];
    const atoms = createWorkEnvironmentAtoms(
      Atom.runtime(
        Layer.effect(EnvironmentRegistry, Effect.die("The test mocks the RPC boundary")),
      ),
    );
    const open = atoms.projectOpenItems({ environmentId, sourceIds: [sourceId] });
    const unmount = registry.mount(open);
    expect(registry.get(open).items).toEqual([todo]);

    server.items = [];
    registry.refresh(open);
    expect(server.reads).toBe(2);
    expect(registry.get(open).items).toEqual([]);
    unmount();
  });
});

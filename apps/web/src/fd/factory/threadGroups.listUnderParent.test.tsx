import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { act, create } from "react-test-renderer";
import { describe, expect, it, vi } from "vite-plus/test";

const groups = vi.hoisted(() => ({
  current: { byAuthor: new Map(), authorOf: new Map<string, string>(), labelOf: new Map() },
}));

// The groups atom reads each environment's Factory deliveries; this test holds them still.
vi.mock("@effect/atom-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@effect/atom-react")>()),
  useAtomValue: () => groups.current,
}));

const { useFactoryListUnderParent } = await import("./threadGroups");

function listUnderParent(underParent: ReadonlySet<string>) {
  let result: ReadonlySet<string> | undefined;
  function Probe() {
    result = useFactoryListUnderParent(underParent);
    return null;
  }
  act(() => {
    create(<Probe />);
  });
  return result!;
}

describe("useFactoryListUnderParent", () => {
  const delegated = `${EnvironmentId.make("env")}\u0000${ThreadId.make("task")}`;
  const reviewer = `${EnvironmentId.make("env")}\u0000${ThreadId.make("reviewer")}`;

  it("keeps the threads its caller reads as shown under a parent", () => {
    const underParent = new Set([delegated]);
    expect(listUnderParent(underParent)).toBe(underParent);
  });

  it("adds the threads under a delivery's author row to them", () => {
    groups.current = {
      byAuthor: new Map(),
      authorOf: new Map([[reviewer, `${EnvironmentId.make("env")}\u0000author`]]),
      labelOf: new Map(),
    };
    expect([...listUnderParent(new Set([delegated]))]).toEqual([delegated, reviewer]);
  });
});

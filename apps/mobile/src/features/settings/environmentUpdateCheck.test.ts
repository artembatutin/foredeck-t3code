import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { mSource } from "gt-react-native";
import { describe, expect, it, vi } from "vite-plus/test";

import { environmentReleaseCheckAtom, releaseCheckError } from "./environmentUpdateCheck";

function makeRegistry() {
  const tasks: Array<() => void> = [];
  const registry = AtomRegistry.make({
    scheduleTask: (task) => {
      tasks.push(task);
      return () => undefined;
    },
  });
  const flush = () => {
    for (let task = tasks.shift(); task !== undefined; task = tasks.shift()) task();
  };
  return { registry, flush };
}

describe("environmentReleaseCheckAtom", () => {
  it("asks no release source and explains how Foredeck is updated", async () => {
    const fetchSpy = vi.fn(() => new Promise<never>(() => undefined));
    vi.stubGlobal("fetch", fetchSpy);
    using _fetch = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
    using _timers = { [Symbol.dispose]: () => vi.useRealTimers() };
    vi.useFakeTimers();
    const { registry, flush } = makeRegistry();
    const atom = environmentReleaseCheckAtom(EnvironmentId.make("env-foredeck"));
    const unmount = registry.mount(atom);

    registry.set(atom, async () => "0.0.40");
    await vi.advanceTimersByTimeAsync(20_000);

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(releaseCheckError(registry.get(atom), mSource)).toBe(
      "Foredeck does not check for or download updates. Update it by reinstalling from its own repository.",
    );
    unmount();
    flush();
  });
});

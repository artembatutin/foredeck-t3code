import { expect, it, vi } from "vite-plus/test";

// A module on an import cycle deadlocks when a test mocks it through importOriginal, so the
// command palette tests, which fake the new thread hook this way, hung instead of failing.
vi.mock(import("~/hooks/useHandleNewThread"), async (importOriginal) => ({
  ...(await importOriginal()),
}));

it("lets a test mock the new thread hook over its real module", async () => {
  // The Work views start new threads, so a hook that imports them closes a cycle back to itself.
  const work = await import("~/fd/work-management");
  const hook = await import("~/hooks/useHandleNewThread");
  expect(work.WorkRouteView).toBeTypeOf("function");
  expect(hook.useNewThreadHandler).toBeTypeOf("function");
});

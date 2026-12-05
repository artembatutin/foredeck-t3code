import { expect, it, vi } from "vite-plus/test";

// A module on an import cycle deadlocks when a test mocks it through importOriginal, so every
// test that fakes one file read this way hangs instead of failing.
vi.mock(import("~/components/files/projectFilesQueryState"), async (importOriginal) => ({
  ...(await importOriginal()),
}));

it("lets a test mock the project file queries over their real module", async () => {
  // Settings reads t3.json through these queries, so it is where a cycle back to them starts.
  const settings = await import("~/components/settings/SettingsScopeContext");
  const queries = await import("~/components/files/projectFilesQueryState");
  expect(settings).toBeDefined();
  expect(queries.useProjectFileQuery).toBeTypeOf("function");
});

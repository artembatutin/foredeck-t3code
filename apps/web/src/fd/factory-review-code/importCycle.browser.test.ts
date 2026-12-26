import { expect, it, vi } from "vite-plus/test";

// A module on an import cycle deadlocks when a test mocks it through importOriginal, so every
// test that fakes the markdown renderer this way hangs instead of failing.
vi.mock(import("~/components/ChatMarkdown"), async (importOriginal) => ({
  ...(await importOriginal()),
}));

it("lets a test mock the markdown renderer over its real module", async () => {
  const markdown = await import("~/components/ChatMarkdown");
  expect(markdown.default).toBeDefined();
});

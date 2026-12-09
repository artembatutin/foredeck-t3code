import { expect, it, vi } from "vite-plus/test";

// The palette, right panel tabs and pull request page import this entry point; the settings
// section's model picker stack belongs to Project settings only.
vi.mock("~/components/chat/ProviderModelPicker", () => {
  throw new Error("The pull request review entry point loaded the model picker");
});

it("loads without the settings section's model picker", async () => {
  const entry = await import("./index");
  expect(entry.reviewConcernTabTitle).toBeTypeOf("function");
  expect(entry.useAgentReviewStart).toBeTypeOf("function");
});

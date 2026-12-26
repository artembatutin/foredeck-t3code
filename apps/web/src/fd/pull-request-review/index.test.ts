import { expect, it, vi } from "vite-plus/test";

// The palette, right panel tabs and pull request page import this entry point; the settings
// section's model picker stack belongs to Project settings only.
vi.mock("~/components/chat/ProviderModelPicker", () => {
  throw new Error("The pull request review entry point loaded the model picker");
});

// The real entry is loaded on purpose, so a path to the picker cannot hide behind a mock. A cold
// load transforms the app's state and connection stack and runs past the 15s default under load.
const COLD_ENTRY_LOAD_MS = 60_000;

it(
  "loads without the settings section's model picker",
  async () => {
    const entry = await import("./index");
    expect(entry.reviewConcernTabTitle).toBeTypeOf("function");
    expect(entry.useAgentReviewStart).toBeTypeOf("function");
  },
  COLD_ENTRY_LOAD_MS,
);

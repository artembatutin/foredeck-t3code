import { expect, it } from "@effect/vitest";

import { ThreadToolkit } from "./tools.ts";

// `snoozedUntil` advertises a bare string, so the description is where a model learns the format.
it("states what snoozedUntil takes in the t3_thread_organize description", () => {
  const description = ThreadToolkit.tools.t3_thread_organize.description;
  expect(description).toContain("future");
  expect(description).toContain("ISO");
});

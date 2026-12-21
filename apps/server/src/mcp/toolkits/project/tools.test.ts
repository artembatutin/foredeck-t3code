import { expect, it } from "@effect/vitest";

import { ProjectToolkit } from "./tools.ts";

it("states in the t3_project_delete description that force deletes the project's threads", () => {
  const description = ProjectToolkit.tools.t3_project_delete.description;
  expect(description).toContain("archived included");
  expect(description).toContain("deletes them too");
});

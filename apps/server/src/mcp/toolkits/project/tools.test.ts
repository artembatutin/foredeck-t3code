import { expect, it } from "@effect/vitest";

import { advertisedJsonSchema } from "../../advertisedJsonSchema.ts";
import { ProjectToolkit } from "./tools.ts";

it("states in the t3_project_delete description that force deletes the project's threads", () => {
  const description = ProjectToolkit.tools.t3_project_delete.description;
  expect(description).toContain("archived included");
  expect(description).toContain("deletes them too");
});

it("advertises that t3_project_update's scripts replaces the whole list", () => {
  const schema = advertisedJsonSchema(ProjectToolkit.tools.t3_project_update) as {
    properties: { scripts: { description?: string } };
  };
  const description = schema.properties.scripts.description;
  expect(description).toContain("whole list");
  expect(description).toContain("t3_project_read");
});

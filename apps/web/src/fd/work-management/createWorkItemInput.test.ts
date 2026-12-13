import { WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { describe, expect, it } from "vite-plus/test";

import { createWorkItemInput, type CreateWorkItemFields } from "./createWorkItemInput";

const sourceId = WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4");
const fields = (overrides: Partial<CreateWorkItemFields> = {}): CreateWorkItemFields => ({
  sourceId,
  title: "  Fix the login page  ",
  body: "",
  labels: [],
  priority: "none",
  clientRequestId: "request-1",
  ...overrides,
});

describe("createWorkItemInput", () => {
  it("sends the chosen priority", () => {
    expect(createWorkItemInput(fields({ priority: "high" }))).toStrictEqual({
      sourceId,
      title: "Fix the login page",
      priority: "high",
      clientRequestId: "request-1",
    });
  });

  it("sends a priority of the source's own scheme by its id, in place of a level", () => {
    expect(createWorkItemInput(fields({ priority: "high", nativePriority: "3" }))).toStrictEqual({
      sourceId,
      title: "Fix the login page",
      nativePriority: "3",
      clientRequestId: "request-1",
    });
  });

  it("sends no priority key for No priority", () => {
    const input = createWorkItemInput(fields());
    expect(Object.hasOwn(input, "priority")).toBe(false);
    expect(input).toStrictEqual({
      sourceId,
      title: "Fix the login page",
      clientRequestId: "request-1",
    });
  });

  it("sends a chosen type and no type key for the source's default", () => {
    expect(createWorkItemInput(fields({ type: "Bug" })).type).toBe("Bug");
    expect(Object.hasOwn(createWorkItemInput(fields({ type: "" })), "type")).toBe(false);
  });

  it("trims labels, dropping empty entries", () => {
    expect(createWorkItemInput(fields({ labels: [" bug", "ui ", ""] })).labels).toStrictEqual([
      "bug",
      "ui",
    ]);
    expect(Object.hasOwn(createWorkItemInput(fields({ labels: [" "] })), "labels")).toBe(false);
  });

  it("adds another feature's labels to the typed ones, each once", () => {
    expect(
      createWorkItemInput(fields({ labels: ["bug", "autopilot"], addedLabels: ["autopilot"] }))
        .labels,
    ).toStrictEqual(["bug", "autopilot"]);
    expect(createWorkItemInput(fields({ addedLabels: ["autopilot"] })).labels).toStrictEqual([
      "autopilot",
    ]);
  });

  it("keeps a non-blank description as typed and drops a blank one", () => {
    expect(createWorkItemInput(fields({ body: "  Steps\n" })).body).toBe("  Steps\n");
    expect(Object.hasOwn(createWorkItemInput(fields({ body: "  \n" })), "body")).toBe(false);
  });
});

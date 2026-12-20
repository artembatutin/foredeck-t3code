import { describe, expect, it } from "vite-plus/test";

import { projectScriptEditorErrorText } from "./projectScriptEditor.logic";

const cannotEdit = "This connection cannot change project actions.";

describe("projectScriptEditorErrorText", () => {
  it("says the connection cannot change actions before any validation runs", () => {
    expect(projectScriptEditorErrorText(false, null, cannotEdit)).toBe(cannotEdit);
  });

  it("shows nothing while changes are allowed and nothing failed", () => {
    expect(projectScriptEditorErrorText(true, null, cannotEdit)).toBeNull();
  });

  it("shows the validation error while changes are allowed", () => {
    expect(projectScriptEditorErrorText(true, "Name is required.", cannotEdit)).toBe(
      "Name is required.",
    );
  });
});

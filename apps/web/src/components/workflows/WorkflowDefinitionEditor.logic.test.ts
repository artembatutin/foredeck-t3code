import { WorkflowRequestError } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  definitionFailureText,
  diskChange,
  staleAfterSave,
} from "./WorkflowDefinitionEditor.logic";

describe("diskChange", () => {
  it.each([
    [
      "a clean editor follows the file",
      { source: "B", baseline: "A", dirty: false, saving: null },
      "follow",
    ],
    [
      "edits over a change are stale",
      { source: "B", baseline: "A", dirty: true, saving: null },
      "stale",
    ],
    [
      "the file it already holds is nothing",
      { source: "A", baseline: "A", dirty: false, saving: null },
      "ignore",
    ],
    // The disk went A → B → A under a draft: nothing left to overwrite, so the warning goes.
    [
      "a change back to the baseline under edits settles",
      { source: "A", baseline: "A", dirty: true, saving: null },
      "settle",
    ],
    [
      "the save's own text is nothing",
      { source: "C", baseline: "A", dirty: true, saving: "C" },
      "ignore",
    ],
    // The disk went A → B → A while C was being saved: back at the baseline, but not what was saved.
    [
      "a change back to the baseline during a save is stale",
      { source: "A", baseline: "A", dirty: true, saving: "C" },
      "stale",
    ],
  ] as const)("%s", (_, input, expected) => {
    expect(diskChange(input)).toBe(expected);
  });
});

describe("staleAfterSave", () => {
  it("settles the change the person saved over and keeps a newer one", () => {
    const b = { source: "B" };
    expect(staleAfterSave(b, b)).toBeNull();
    const a = { source: "A" };
    expect(staleAfterSave(a, b)).toBe(a);
    expect(staleAfterSave(a, null)).toBe(a);
    // The disk went B → A → B while the save was out: back at the same text, but a change of its own.
    const bAgain = { source: "B" };
    expect(staleAfterSave(bAgain, b)).toBe(bAgain);
  });
});

describe("definitionFailureText", () => {
  it("gives a tagged error's sentence without its class name", () => {
    const error = new WorkflowRequestError({ message: "The file is read-only." });
    expect(definitionFailureText(error)).toBe("The file is read-only.");
  });

  it("gives a translatable error's sentence in the active language", () => {
    const error = Object.assign(new Error("Could not write the file."), {
      i18nMessage: ["Could not write the file."],
    });
    const french = ((text: unknown) => `[fr] ${String(text)}`) as NonNullable<
      Parameters<typeof definitionFailureText>[1]
    >;
    expect(definitionFailureText(error, french)).toBe("[fr] Could not write the file.");
  });

  it("gives a failure that is not an Error as text", () => {
    expect(definitionFailureText(404)).toBe("404");
  });
});

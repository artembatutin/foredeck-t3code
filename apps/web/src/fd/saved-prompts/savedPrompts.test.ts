import { describe, expect, it } from "vite-plus/test";

import { projectSettingsTabForHash } from "../project-settings-tabs";
import {
  addSavedPrompt,
  editSavedPrompt,
  NAME_MAX_LENGTH,
  PROMPT_MAX_LENGTH,
  restoreSavedPrompt,
  SAVED_PROMPTS_MAX,
  savedPromptsSettingsLink,
  sharedSavedPrompts,
} from "./savedPrompts";

const existing = [{ id: "a", name: "Review branch", prompt: "Review this branch." }];
const filled = Array.from({ length: SAVED_PROMPTS_MAX }, (_, index) => ({
  id: `p${index}`,
  name: `Prompt ${index}`,
  prompt: "Do it.",
}));

describe("addSavedPrompt", () => {
  it("appends a trimmed prompt", () => {
    expect(
      addSavedPrompt(existing, { id: "b", name: " Fix checks ", prompt: " Fix them. " }),
    ).toEqual({ prompts: [...existing, { id: "b", name: "Fix checks", prompt: "Fix them." }] });
  });

  it.each([
    ["a blank name", existing, { name: "  ", prompt: "x" }, "name"],
    [
      "a name that is too long",
      existing,
      { name: "n".repeat(NAME_MAX_LENGTH + 1), prompt: "x" },
      "name",
    ],
    ["a blank prompt", existing, { name: "New", prompt: " " }, "prompt"],
    [
      "a prompt that is too long",
      existing,
      { name: "New", prompt: "p".repeat(PROMPT_MAX_LENGTH + 1) },
      "prompt",
    ],
    ["a name taken in another case", existing, { name: "review BRANCH", prompt: "x" }, "duplicate"],
    ["a full list", filled, { name: "One more", prompt: "x" }, "full"],
  ] as const)("refuses %s", (_name, prompts, input, refusal) => {
    expect(addSavedPrompt(prompts, { id: "new", ...input })).toEqual({ refusal });
  });
});

describe("editSavedPrompt", () => {
  const two = [
    { id: "a", name: "Review branch", prompt: "Review this branch." },
    { id: "b", name: "Fix checks", prompt: "Fix them." },
  ];

  it("changes the entry in place, keeping its id and position", () => {
    expect(
      editSavedPrompt(two, { id: "a", name: " Review PR ", prompt: " Review this PR. " }),
    ).toEqual({ prompts: [{ id: "a", name: "Review PR", prompt: "Review this PR." }, two[1]] });
  });

  it("accepts a prompt keeping its own name in other capitals", () => {
    expect(
      editSavedPrompt(two, { id: "a", name: "review BRANCH", prompt: "Review this branch." }),
    ).toEqual({
      prompts: [{ id: "a", name: "review BRANCH", prompt: "Review this branch." }, two[1]],
    });
  });

  it("edits a prompt in a full list", () => {
    expect(editSavedPrompt(filled, { id: "p0", name: "Prompt 0", prompt: "New." })).toEqual({
      prompts: [{ id: "p0", name: "Prompt 0", prompt: "New." }, ...filled.slice(1)],
    });
  });

  it.each([
    ["another prompt's name", { name: "fix CHECKS", prompt: "x" }, "duplicate"],
    ["an empty name", { name: "  ", prompt: "x" }, "name"],
    ["a name that is too long", { name: "n".repeat(NAME_MAX_LENGTH + 1), prompt: "x" }, "name"],
    ["an empty prompt", { name: "New", prompt: " " }, "prompt"],
    [
      "a prompt that is too long",
      { name: "New", prompt: "p".repeat(PROMPT_MAX_LENGTH + 1) },
      "prompt",
    ],
  ] as const)("refuses %s", (_name, input, refusal) => {
    expect(editSavedPrompt(two, { id: "a", ...input })).toEqual({ refusal });
  });
});

describe("sharedSavedPrompts", () => {
  const other = [{ id: "b", name: "Fix checks", prompt: "Fix them." }];

  it.each([
    ["one checkout", [existing], existing],
    [
      "checkouts holding equal lists",
      [existing, existing.map((entry) => ({ ...entry }))],
      existing,
    ],
    ["checkouts holding different lists", [existing, other], null],
    ["a checkout that has none yet", [existing, []], null],
    ["a checkout whose prompt text differs", [existing, [{ ...existing[0]!, prompt: "x" }]], null],
  ] as const)("for %s", (_name, lists, shared) => {
    expect(sharedSavedPrompts(lists)).toEqual(shared);
  });
});

describe("restoreSavedPrompt", () => {
  const removed = { id: "r", name: "Removed", prompt: "Bring it back." };

  it("puts the prompt back at its place, or at the end of a shorter list", () => {
    const fix = { id: "b", name: "Fix checks", prompt: "Fix them." };
    expect(restoreSavedPrompt([...existing, fix], removed, 1)).toEqual([existing[0], removed, fix]);
    expect(restoreSavedPrompt(existing, removed, 5)).toEqual([...existing, removed]);
  });

  it.each([
    ["it already holds its id", [{ ...existing[0]!, id: "r" }]],
    ["it already holds its name in another case", [{ id: "x", name: "removed", prompt: "Other." }]],
    ["it is full", filled],
  ])("writes nothing when %s", (_, prompts) => {
    expect(restoreSavedPrompt(prompts, removed, 0)).toBeNull();
  });
});

describe("savedPromptsSettingsLink", () => {
  it("opens the project's settings at the Saved prompts section on the Threads tab", () => {
    const link = savedPromptsSettingsLink("github.com/acme/app");
    expect(link.to).toBe("/settings/projects");
    expect(link.search).toEqual({ project: "github.com/acme/app" });
    expect(link.hash).toBe("saved-prompts");
    expect(projectSettingsTabForHash(link.hash)).toBe("threads");
  });
});

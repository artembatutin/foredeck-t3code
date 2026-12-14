import { describe, expect, it } from "vite-plus/test";

import { classifyCriteria, criterionCheck, doneWhenCriteria } from "./criteriaClasses.ts";

describe("doneWhenCriteria", () => {
  it("reads the Done when bullets, with their wrapped lines, up to the next heading", () => {
    const description = [
      "You own the codebase.",
      "",
      "## Behavior wanted",
      "",
      "- Not a criterion.",
      "",
      "## Done when",
      "",
      "- Web tests cover a row and a card.",
      "- One pass in the real web client,",
      "  on a Markdown project.",
      "1. The pull request says whether mobile rows get it.",
      "",
      "## After it ships, look at",
      "",
      "- Not a criterion either.",
    ].join("\n");
    expect(doneWhenCriteria(description)).toEqual([
      "Web tests cover a row and a card.",
      "One pass in the real web client, on a Markdown project.",
      "The pull request says whether mobile rows get it.",
    ]);
  });

  it("reads a bold Done when label too, and nothing without one", () => {
    expect(doneWhenCriteria("**Done when**\n- Tests pass.")).toEqual(["Tests pass."]);
    expect(doneWhenCriteria("## Behavior wanted\n- Tests pass.")).toEqual([]);
  });
});

describe("criterionCheck", () => {
  it.each([
    ["Web tests cover the priority menu.", "review"],
    ["New strings are wrapped and catalogs regenerated.", "review"],
    ["One pass in the real web client on a Markdown project.", "owner"],
    ["Approved screenshots for the store listing.", "owner"],
    ["A manual pass on a physical device.", "owner"],
    ["Say so in the pull request.", "pull_request"],
    ["The PR notes the follow-ups.", "pull_request"],
  ] as const)("classes %j as %s", (text, check) => {
    expect(criterionCheck(text)).toBe(check);
  });
});

describe("classifyCriteria", () => {
  it("numbers the criteria from 1 in their order", () => {
    expect(
      classifyCriteria(
        "## Done when\n- Tests cover it.\n- One real client pass.\n- Say so in the pull request.",
      ),
    ).toEqual([
      { criterion: 1, text: "Tests cover it.", check: "review" },
      { criterion: 2, text: "One real client pass.", check: "owner" },
      { criterion: 3, text: "Say so in the pull request.", check: "pull_request" },
    ]);
  });
});

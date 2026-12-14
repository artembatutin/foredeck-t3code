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
    ["Pull request bodies mention mobile.", "pull_request"],
    ["The PR body notes whether evals were run.", "pull_request"],
    ["Run it once, and say in the pull request whether mobile is covered.", "pull_request"],
    ["Owner's to check: the release notes read well.", "owner"],
    ["The app is configured in the Sentry dashboard.", "owner"],
  ] as const)("classes %j as %s", (text, check) => {
    expect(criterionCheck(text)).toBe(check);
  });

  // Behaviours that tests or the code must show only mention a pull request, a manual step or a
  // real-client pass; classed out of review they would never block.
  it.each([
    "A passing verdict with only non-review criteria left moves on to the pull request.",
    "Server tests show a failed push leaves the pull request unopened.",
    "The PR list shows a draft badge, covered by a web test.",
    "The owner no longer edits the item by hand to resume; a server test proves it.",
    "Users no longer refresh the list manually; a test covers the auto refresh.",
    "Factory should report the failure in the pull request.",
    "PR-stage criteria are checked at the pr stage against the body Factory writes.",
    "Owner criteria appear in the delivery panel with its real-client pass summary.",
    "Screenshot tests cover the empty state.",
    "One pass in the real web client, and web tests cover the menu.",
  ])("keeps %j in review, where it blocks", (text) => {
    expect(criterionCheck(text)).toBe("review");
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

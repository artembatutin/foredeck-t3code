import type { FactoryReviewSummary, FactoryVerifyReceipt } from "@t3tools/contracts/fd/factory";
import { describe, expect, it } from "vite-plus/test";

import { pullRequestTextProblems } from "../git/publishedText.ts";
import {
  missingPullRequestCriteria,
  renderPullRequestBody,
  renderPullRequestTitle,
  withLinkedPullRequests,
} from "./prBody.ts";

const commits = (...subjects: ReadonlyArray<string>) => subjects.map((subject) => ({ subject }));
const item = (title: string, key = "fd-aaaaaa") => ({ key, title });
const feat = commits("feat: add the export");

describe("renderPullRequestTitle", () => {
  it.each([
    ["a commit's type alone", commits("fix: write the header"), "fix: fd-aaaaaa Add the button"],
    ["its scope", commits("feat(web): add it"), "feat(web): fd-aaaaaa Add the button"],
    ["a breaking mark", commits("feat(api)!: drop it"), "feat(api)!: fd-aaaaaa Add the button"],
    [
      "the most significant of several types",
      commits("test: cover it", "feat: add it", "fix: repair it", "docs: note it"),
      "feat: fd-aaaaaa Add the button",
    ],
    [
      "a scope every commit of the type shares",
      commits("fix(web): a", "docs: b", "fix(web): c"),
      "fix(web): fd-aaaaaa Add the button",
    ],
    [
      "no scope when commits of the type differ",
      commits("feat(web): a", "feat(api): b"),
      "feat: fd-aaaaaa Add the button",
    ],
    [
      "a breaking mark from any commit",
      commits("feat: a", "chore(deps)!: b"),
      "feat!: fd-aaaaaa Add the button",
    ],
  ])("takes %s from the delivery's commits", (_name, subjects, expected) => {
    expect(renderPullRequestTitle(item("Add the button"), subjects)).toBe(expected);
  });

  it("shortens the preserved long sample at a word boundary and keeps its key", () => {
    const title = renderPullRequestTitle(
      item(
        "Add an exported formatDuration(minutes) function in src/format-duration.js using built-in JavaScript only, with behavior tests and a concise README example. Keep the change small.",
        "fd-11nezn",
      ),
      feat,
    );
    expect(title).toBe("feat: fd-11nezn Add an exported formatDuration(minutes) function in");
    expect(pullRequestTextProblems({ title, body: "", key: "fd-11nezn" })).toEqual([]);
  });

  it("keeps the preserved sample's key and whole words under a scope too", () => {
    const title = renderPullRequestTitle(
      item(
        "fd-11nezn: Add an exported formatDuration(minutes) function in src/format-duration.js using built-in JavaScript only, with behavior tests and a concise README example. Keep the change small.",
        "fd-11nezn",
      ),
      commits("feat(format): add the duration formatter"),
    );
    expect(title).toBe("feat(format): fd-11nezn Add an exported formatDuration(minutes) function");
    expect(pullRequestTextProblems({ title, body: "", key: "fd-11nezn" })).toEqual([]);
  });

  it("does not repeat a key the title opens with", () => {
    expect(renderPullRequestTitle(item("fd-aaaaaa: Add the button"), feat)).toBe(
      "feat: fd-aaaaaa Add the button",
    );
    // Only that key: a longer one that starts the same is the title's own text.
    expect(renderPullRequestTitle(item("fd-aaaaaa-2 is related"), feat)).toBe(
      "feat: fd-aaaaaa fd-aaaaaa-2 is related",
    );
  });

  it("keeps one line, the first with text, of a multiline title", () => {
    expect(
      renderPullRequestTitle(
        item("\n  Add   the\tbutton \r\nCo-authored-by: GitHub Copilot\n\nMore."),
        feat,
      ),
    ).toBe("feat: fd-aaaaaa Add the button");
  });

  it.each([
    ["a sentence's end", "Add the button.", "feat: fd-aaaaaa Add the button"],
    ["only punctuation", "...", "feat: fd-aaaaaa"],
    ["nothing", "", "feat: fd-aaaaaa"],
    ["blank lines", "\n \n", "feat: fd-aaaaaa"],
  ])("leaves no stray end for %s", (_name, title, expected) => {
    expect(renderPullRequestTitle(item(title), feat)).toBe(expected);
  });

  it("keeps only whole words, ending where the next would not fit", () => {
    const words = `${"a".repeat(30)} ${"b".repeat(25)} ${"c".repeat(10)}`;
    expect(renderPullRequestTitle(item(words), feat)).toBe(
      `feat: fd-aaaaaa ${"a".repeat(30)} ${"b".repeat(25)}`,
    );
    // One word short of the limit: the next, long as it is, stays out whole.
    const link = `Fix https://tracker.example.com/${"x".repeat(100)}`;
    expect(renderPullRequestTitle(item(link), feat)).toBe("feat: fd-aaaaaa Fix");
    // End punctuation does not count against the room it would leave.
    expect(renderPullRequestTitle(item(`${"x".repeat(56)}.`), feat)).toBe(
      `feat: fd-aaaaaa ${"x".repeat(56)}`,
    );
  });

  it.each([
    ["an unbroken identifier", "x".repeat(500)],
    ["a URL", `https://tracker.example.com/${"items/".repeat(20)}`],
    ["a word ending in a surrogate pair", `${"x".repeat(55)}😀`],
  ])("never cuts %s, leaving a first word that cannot fit to the gate", (_name, text) => {
    const title = renderPullRequestTitle(item(text), feat);
    expect(title).toBe(`feat: fd-aaaaaa ${text}`);
    expect(pullRequestTextProblems({ title, body: "", key: "fd-aaaaaa" })).toEqual([
      { field: "title", rule: "malformed_title" },
    ]);
  });

  it("gives up its scope when that is what lets the first word fit", () => {
    const word = "x".repeat(50);
    expect(renderPullRequestTitle(item(word), commits("feat(format): add it"))).toBe(
      `feat: fd-aaaaaa ${word}`,
    );
    const short = "x".repeat(30);
    expect(renderPullRequestTitle(item(short), commits("feat(format): add it"))).toBe(
      `feat(format): fd-aaaaaa ${short}`,
    );
  });

  it("gives up a scope that would crowd out the summary", () => {
    const scope = "s".repeat(40);
    expect(renderPullRequestTitle(item("Add the button"), commits(`feat(${scope}): a`))).toBe(
      "feat: fd-aaaaaa Add the button",
    );
  });

  it("falls back to a neutral type for commits with none, which the gate then refuses", () => {
    expect(renderPullRequestTitle(item("Add the button"), commits("Add the button"))).toBe(
      "chore: fd-aaaaaa Add the button",
    );
  });

  it("never cuts a key, leaving the gate to refuse one that cannot fit", () => {
    const key = `PROJ-${"1".repeat(80)}`;
    const title = renderPullRequestTitle(item("Add the button", key), feat);
    expect(title).toBe(`feat: ${key}`);
    expect(pullRequestTextProblems({ title, body: "", key })).toEqual([
      { field: "title", rule: "malformed_title" },
    ]);
  });

  it.each([
    ["names a provider", "Port the export to the Claude adapter", "ai_name"],
    ["credits an assistant", "Export. Co-authored-by: GitHub Copilot", "ai_name"],
    ["carries attribution", "Add the export, generated with a tool", "ai_attribution"],
  ])("leaves a title that %s for the gate to refuse", (_name, text, rule) => {
    const title = renderPullRequestTitle(item(text), feat);
    expect(pullRequestTextProblems({ title, body: "", key: "fd-aaaaaa" })).toEqual([
      { field: "title", rule },
    ]);
  });

  it("renders a parent's title like a single item's, over its whole branch's commits", () => {
    expect(
      renderPullRequestTitle(
        item("Add the export button", "fd-parent"),
        commits("feat: export the table", "fix: write the header row first"),
      ),
    ).toBe("feat: fd-parent Add the export button");
  });
});

describe("renderPullRequestBody", () => {
  it("names the Sentry issue a delivery fixes, and adds no such line for other sources", () => {
    const body = (kind: "sentry" | "jira") =>
      renderPullRequestBody({
        item: { kind, key: "WEB-1A2", title: "TypeError in checkout", url: null },
        tasks: [],
      });
    expect(body("sentry").split("\n").slice(0, 2)).toEqual([
      "Work item WEB-1A2: TypeError in checkout",
      "Fixes WEB-1A2",
    ]);
    expect(body("jira")).not.toContain("Fixes");
  });

  const receipt: FactoryVerifyReceipt = {
    version: 1,
    headSha: "a".repeat(40),
    tree: "c".repeat(40),
    startedAt: "2026-10-24T10:00:00.000Z",
    finishedAt: "2026-10-24T10:00:10.000Z",
    code: 0,
    timedOut: false,
    durationMs: 10_000,
    command: { executable: "npm", args: ["run", "test"] },
    settingsHash: "settings-1",
    platform: "darwin-arm64",
    logPath: "/t3/userdata/fd-factory/delivery-1/verify-1.log",
    outputHash: "output-1",
  };
  const summary = (criteria?: FactoryReviewSummary["criteria"]): FactoryReviewSummary => ({
    headSha: receipt.headSha,
    verdict: "pass",
    blocking: false,
    findings: { high: 0, medium: 0, low: 0 },
    reviewedAt: "2026-10-24T10:01:00.000Z",
    ...(criteria === undefined ? {} : { criteria }),
  });

  it("lists the criteria the review judged, so an item without any shows what was inferred", () => {
    const body = (criteria?: FactoryReviewSummary["criteria"]) =>
      renderPullRequestBody({
        item: { kind: "markdown", key: "fd-1", title: "Add subtract", url: null },
        tasks: [
          { title: "Add subtract", receipt, review: { round: 1, summary: summary(criteria) } },
        ],
      });
    expect(
      body([
        { criterion: 1, requirement: "subtract(5, 3) returns 2." },
        { criterion: 2, requirement: "A test covers subtract." },
      ]),
    ).toContain(
      "   - Acceptance criteria, as reviewed:\n     1. subtract(5, 3) returns 2.\n     2. A test covers subtract.",
    );
    expect(body()).not.toContain("Acceptance criteria");
  });

  it("writes the criteria left to it and to the owner, and finds each one it must hold", () => {
    const left = [
      {
        criterion: 2,
        leftFor: "owner" as const,
        requirement: "One real web client pass.",
        evidence: "The author reports a real web client pass.",
      },
      {
        criterion: 3,
        leftFor: "pull_request" as const,
        requirement: "The pull request says whether mobile is covered.",
        evidence: "Mobile is not covered; a follow-up item tracks it.",
      },
    ];
    const task = {
      title: "Add subtract",
      receipt,
      review: { round: 1, summary: summary(), left },
    };
    const written = renderPullRequestBody({
      item: { kind: "markdown", key: "fd-1", title: "Add subtract", url: null },
      tasks: [task],
    });
    expect(written).toContain(
      "   - Checked in this pull request:\n     3. Mobile is not covered; a follow-up item tracks it.\n   - Left for you to check:\n     2. The author reports a real web client pass.",
    );
    expect(missingPullRequestCriteria(written, [task])).toEqual([]);
    // A body that lost the line, as one cut to the host's limit would, is caught.
    const cut = written.slice(0, written.indexOf("   - Checked in this pull request:"));
    expect(missingPullRequestCriteria(cut, [task])).toEqual([3]);
  });
});

describe("withLinkedPullRequests", () => {
  const web = { name: "web", url: "https://github.com/acme/web/pull/21" };
  const docs = { name: "docs", url: "https://github.com/acme/docs/pull/4" };

  it("adds the list after the body, and a repeat replaces only the list", () => {
    const body = "Work item fd-1: Add subtract\n\nAccepted tasks:";
    const linked = withLinkedPullRequests(body, [web]);
    expect(linked.startsWith(`${body}\n\n<!-- factory:delivery-pull-requests -->`)).toBe(true);
    expect(linked).toContain(`- web: ${web.url}`);
    expect(withLinkedPullRequests(linked, [web])).toBe(linked);

    // The owner's text around the list stays where it is.
    const edited = `Owner note.\n\n${linked}\n\nMore from the owner.`;
    const again = withLinkedPullRequests(edited, [web, docs]);
    expect(again.startsWith(`Owner note.\n\n${body}\n\n`)).toBe(true);
    expect(again.endsWith("\n\nMore from the owner.")).toBe(true);
    expect(again).toContain(`- docs: ${docs.url}`);
    expect(again.match(/factory:delivery-pull-requests/g)).toHaveLength(2);
  });
});

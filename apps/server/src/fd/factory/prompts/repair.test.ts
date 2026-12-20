import { ThreadId } from "@t3tools/contracts";
import type { FactoryVerifyReceipt } from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { describe, expect, it } from "vite-plus/test";

import type { FactoryReviewBlockingRule } from "../review/validate.ts";
import {
  ASK_OWNER,
  CHECKS_IN_FOREGROUND,
  COMMIT_BEFORE_ENDING,
  DEPENDENT_TESTS,
  renderAuthorPrompt,
  STATEMENT_IN_A_FILE,
  TEST_FAILS_WITHOUT_CHANGE,
  verifyRule,
} from "./author.ts";
import { renderFixCommitPrompt } from "./fixCommit.ts";
import { otherBlockingReasons, renderFixReviewPrompt } from "./fixReview.ts";
import { renderFixVerifyPrompt } from "./fixVerify.ts";
import { type FactoryCurrentItem, withCurrentItem } from "./itemUpdate.ts";
import { fence, type FactoryReviewFinding, repairRules } from "./repair.ts";
import { renderReviewFollowUpPrompt } from "./reviewFollowUp.ts";

const branch = "work/fd-aaaaaa";
const baseline = "b".repeat(40);
const receipt = (overrides: Partial<FactoryVerifyReceipt> = {}): FactoryVerifyReceipt => ({
  version: 1,
  headSha: "a".repeat(40),
  tree: "c".repeat(40),
  startedAt: "2026-10-24T10:00:00.000Z",
  finishedAt: "2026-10-24T10:02:03.000Z",
  code: 1,
  timedOut: false,
  durationMs: 123_400,
  command: { executable: "vp", args: ["test", "run"] },
  settingsHash: "settings-1",
  platform: "darwin-arm64",
  logPath: "/t3/userdata/fd-factory/delivery-1/verify-1.log",
  outputHash: "output-1",
  ...overrides,
});
const tail = "FAIL src/export.test.ts > exports a header row\nAssertionError: expected 1 to be 2";

const emptyTable: FactoryReviewFinding = {
  id: "empty-table",
  severity: "high",
  required: true,
  file: "src/export.ts",
  line: 12,
  detail: "An empty table exports no header row, so the CSV cannot be re-imported.",
};
const naming: FactoryReviewFinding = {
  id: "export-name",
  severity: "low",
  required: false,
  file: "src/export.ts",
  line: null,
  detail: "The export is named for its format only.",
};

const REASSESS = "Reassess the root cause";

const itemRef = {
  sourceId: WorkSourceId.make("7e2aa85e-9347-44ce-b019-cb8dfd365b20"),
  itemId: WorkItemId.make("fd-aaaaaa"),
};
const authorThread = ThreadId.make("thread-author");
const reviewerThread = ThreadId.make("thread-reviewer");
const EDITED = "Users can export the current table as CSV. No eval is required.";

/**
 * The item as a turn reads it now, edited to `EDITED` after both threads started, and the scope
 * each thread's link recorded when it started.
 */
const currentItem = (
  started: Readonly<Record<ThreadId, string>>,
  scopeFingerprint = "scope-edited",
): FactoryCurrentItem => ({
  ref: itemRef,
  key: "fd-aaaaaa",
  title: "Add the export button",
  url: null,
  locator: "tasks/fd-aaaaaa.md",
  body: EDITED,
  bodyTruncated: false,
  scopeFingerprint,
  links: Object.entries(started).map(([threadId, fingerprint]) => ({
    ref: itemRef,
    threadId: ThreadId.make(threadId),
    source: "started" as const,
    origin: "factory" as const,
    linkedAt: "2026-10-24T09:00:00.000Z",
    snapshot: {
      key: "fd-aaaaaa",
      title: "Add the export button",
      status: "in_progress" as const,
      url: null,
      revision: "revision-1",
      autoStarted: false,
      scopeFingerprint: fingerprint,
    },
    run: null,
  })),
});

/** What a thread is told once its item changed under it, ahead of the turn's own prompt. */
const expectCurrentItemLeads = (sent: string, prompt: string) => {
  expect(sent).toContain(
    [
      "Work item fd-aaaaaa changed after this thread started: Add the export button",
      "File: tasks/fd-aaaaaa.md",
    ].join("\n"),
  );
  expect(sent).toContain(`Description:\n${EDITED}`);
  expect(sent).toContain(
    "It replaces the one you were given earlier: judge every criterion as the item now reads",
  );
  expect(sent.endsWith(`\n\n${prompt}`)).toBe(true);
};

const authorPrompt = renderAuthorPrompt({
  item: {
    ref: itemRef,
    key: "fd-aaaaaa",
    title: "Add the export button",
    url: null,
    body: "Users can export the current table as CSV.",
    bodyTruncated: false,
  },
  branch,
  verifyCommand: null,
});

/** Each rule a repair turn shares with the first author prompt, rendered as the same rule line. */
const expectAuthorTurnRules = (prompt: string) => {
  for (const rule of [
    CHECKS_IN_FOREGROUND,
    COMMIT_BEFORE_ENDING,
    DEPENDENT_TESTS,
    STATEMENT_IN_A_FILE,
    TEST_FAILS_WITHOUT_CHANGE,
  ]) {
    expect(authorPrompt).toContain(`\n- ${rule}\n`);
    expect(prompt).toContain(`\n- ${rule}`);
  }
};

/** The foreground-checks rule line, found by what it must say rather than by its exact text. */
const backgroundCheckLines = (prompt: string) =>
  prompt
    .split("\n")
    .map((line) => line.trim())
    .filter(
      (line) =>
        line.startsWith("- ") &&
        line.includes("`t3_background_wait`") &&
        line.includes("Factory reads the branch the moment your turn ends") &&
        line.includes("commit and say in your summary which check was not seen to pass"),
    );

describe("a repair turn's background-check rule", () => {
  it("is the author prompt's line in a fix-verify and a fix-review turn", () => {
    const authorLines = backgroundCheckLines(authorPrompt);
    expect(authorLines).toEqual([`- ${CHECKS_IN_FOREGROUND}`]);
    for (const prompt of [
      renderFixVerifyPrompt({ receipt: receipt(), tail, branch, round: 1 }),
      renderFixReviewPrompt({
        headSha: "a".repeat(40),
        findings: [emptyTable],
        otherReasons: [],
        branch,
        round: 1,
      }),
    ]) {
      expect(backgroundCheckLines(prompt)).toEqual(authorLines);
    }
  });
});

describe("repairRules", () => {
  it("has a repair turn put a statement the item asks for in a file, never only a commit message", () => {
    for (const round of [1, 2]) {
      expect(repairRules({ branch, round })).toContain(
        "\n- When the item asks you to say or state something, such as whether another client is affected, check it in the code first, then put the answer in a file this branch changes: a test that proves it where one can, otherwise the doc that owns the subject. A commit message or your summary alone does not count, and never add an empty commit.\n",
      );
    }
  });
});

const FOCUSED_REPAIR_CHECKS =
  "\n- Run focused checks while you work. The server verifies the commit again after your turn.\n";

describe("a repair turn's verify rule", () => {
  const verifyLine = `\n- ${verifyRule("vp test run")}\n`;
  const reviewInput = {
    headSha: "a".repeat(40),
    findings: [emptyTable],
    otherReasons: [],
    branch,
    round: 1,
  };

  it("is the author prompt's rule line for the command of the receipt a fix-verify turn reports", () => {
    const authorWithVerify = renderAuthorPrompt({
      item: {
        ref: itemRef,
        key: "fd-aaaaaa",
        title: "Add the export button",
        url: null,
        body: "Users can export the current table as CSV.",
        bodyTruncated: false,
      },
      branch,
      verifyCommand: "vp test run",
    });
    expect(authorWithVerify).toContain(verifyLine);
    for (const round of [1, 2]) {
      const prompt = renderFixVerifyPrompt({ receipt: receipt(), tail, branch, round });
      expect(prompt).toContain(verifyLine);
      expect(prompt).not.toContain(FOCUSED_REPAIR_CHECKS);
    }
  });

  it("is in a fix-review turn given a verify command, and the focused-checks line without one", () => {
    const withCommand = renderFixReviewPrompt({ ...reviewInput, verifyCommand: "vp test run" });
    expect(withCommand).toContain(verifyLine);
    expect(withCommand).not.toContain(FOCUSED_REPAIR_CHECKS);
    const without = renderFixReviewPrompt(reviewInput);
    expect(without).toContain(FOCUSED_REPAIR_CHECKS);
    expect(without).not.toContain("run the project's verify command");
  });

  it("gives way to a project's rules override in both turns", () => {
    const rulesOverride = "Rules:\n- Follow the project's own rules.";
    for (const prompt of [
      renderFixVerifyPrompt({ receipt: receipt(), tail, branch, round: 1, rulesOverride }),
      renderFixReviewPrompt({ ...reviewInput, verifyCommand: "vp test run", rulesOverride }),
    ]) {
      expect(prompt).toContain(`\n\n${rulesOverride}\n\n`);
      expect(prompt).not.toContain(verifyRule("vp test run"));
      expect(prompt).not.toContain("run the project's verify command");
    }
  });
});

describe("a repair turn's ask-owner section", () => {
  const reviewInput = {
    headSha: "a".repeat(40),
    findings: [emptyTable],
    otherReasons: [],
    branch,
    round: 1,
  };

  it("is the author prompt's section in a fix-verify and a fix-review turn", () => {
    expect(authorPrompt).toContain(`\n\n${ASK_OWNER}\n\n`);
    for (const prompt of [
      renderFixVerifyPrompt({ receipt: receipt(), tail, branch, round: 1 }),
      renderFixReviewPrompt(reviewInput),
    ]) {
      expect(prompt).toContain(`\n\n${ASK_OWNER}\n\nRules:\n`);
    }
  });

  it("stays outside a project's rules override in both turns", () => {
    const rulesOverride = "Rules:\n- Follow the project's own rules.";
    for (const prompt of [
      renderFixVerifyPrompt({ receipt: receipt(), tail, branch, round: 1, rulesOverride }),
      renderFixReviewPrompt({ ...reviewInput, rulesOverride }),
    ]) {
      expect(prompt).toContain(`\n\n${ASK_OWNER}\n\n${rulesOverride}\n\n`);
    }
  });
});

describe("renderFixVerifyPrompt", () => {
  const prompt = renderFixVerifyPrompt({ receipt: receipt(), tail, branch, round: 1 });

  it("names the failed commit, the command, how it ended and the end of its output", () => {
    for (const expected of [
      `Factory verified commit ${"a".repeat(40)} on branch \`${branch}\` and the check failed: exit code 1 after 123 s.`,
      "Command: `vp test run`",
      `The end of its output:\n\`\`\`text\n${tail}\n\`\`\``,
      "find why this check fails and fix it",
      "never adjust expected results to hide a bug",
      "leave the worktree clean",
      "Never name an AI agent, model or provider in commits",
      "never push, merge, switch branches",
    ]) {
      expect(prompt).toContain(expected);
    }
    expect(prompt).not.toContain(REASSESS);
  });

  it("states the author's foreground, commit-before-ending and failing-test rules", () => {
    expectAuthorTurnRules(prompt);
  });

  it("says a cut log is longer and where to read all of it", () => {
    const cut = renderFixVerifyPrompt({
      receipt: receipt(),
      tail,
      tailCut: true,
      branch,
      round: 1,
    });
    expect(cut).toContain(`The end of its output:\n\`\`\`text\n${tail}\n\`\`\``);
    expect(cut).toContain(
      "This is only the end of a longer log, and the cause may come before it. Before you change code, read the whole log at `/t3/userdata/fd-factory/delivery-1/verify-1.log`, or run the command again in the foreground if you cannot read that path.",
    );
  });

  it("keeps a log that fits unchanged", () => {
    expect(
      renderFixVerifyPrompt({ receipt: receipt(), tail, tailCut: false, branch, round: 1 }),
    ).toBe(prompt);
    expect(prompt).not.toContain("longer log");
    expect(prompt).not.toContain(receipt().logPath);
  });

  it("names a timeout", () => {
    expect(
      renderFixVerifyPrompt({
        receipt: receipt({ code: null, timedOut: true }),
        tail,
        branch,
        round: 1,
      }),
    ).toContain("the check failed: timed out after 123 s.");
  });

  it("asks a later round to reassess the root cause", () => {
    expect(renderFixVerifyPrompt({ receipt: receipt(), tail, branch, round: 2 })).toContain(
      `This is repair round 2: the earlier round did not fix it. ${REASSESS}`,
    );
  });

  it("says when the command printed nothing", () => {
    const quiet = renderFixVerifyPrompt({ receipt: receipt(), tail: "", branch, round: 1 });
    expect(quiet).toContain("The command printed nothing.");
    expect(quiet).not.toContain("```text");
  });

  it("keeps a tail with its own fences inside one block", () => {
    const fenced = "```\nnot the end\n```";
    expect(renderFixVerifyPrompt({ receipt: receipt(), tail: fenced, branch, round: 1 })).toContain(
      `\`\`\`\`text\n${fenced}\n\`\`\`\``,
    );
  });
});

describe("fence", () => {
  it.each([
    ["plain text", "x", "```"],
    ["a backtick run of three", "a ``` b", "````"],
    ["a backtick run of five", "`````", "``````"],
  ] as const)("outlasts %s", (_, text, marker) => {
    expect(fence(text)).toBe(`${marker}\n${text}\n${marker}`);
  });
});

describe("renderFixReviewPrompt", () => {
  const prompt = renderFixReviewPrompt({
    headSha: "a".repeat(40),
    findings: [emptyTable, naming],
    otherReasons: ["Criterion 2 is untested.", 'Missing evidence: "the import test".'],
    branch,
    round: 1,
  });

  it("lists each finding to fix with its id, severity, location and detail", () => {
    expect(prompt).toContain(
      [
        "Findings to fix:",
        "- `empty-table` (high, required) at src/export.ts:12: An empty table exports no header row, so the CSV cannot be re-imported.",
        "- `export-name` (low) at src/export.ts: The export is named for its format only.",
      ].join("\n"),
    );
  });

  it("lists the review's other blocking reasons", () => {
    expect(prompt).toContain(
      [
        "Also blocking:",
        "- Criterion 2 is untested.",
        '- Missing evidence: "the import test".',
      ].join("\n"),
    );
  });

  it("asks for a reply by finding id, which the reviewer checks", () => {
    expect(prompt).toContain(`An independent review of commit ${"a".repeat(40)}`);
    expect(prompt).toContain("goes through the findings by id");
    expect(prompt).toContain("The reviewer checks your reply against the code.");
    expect(prompt).not.toContain(REASSESS);
  });

  it("states the author's foreground, commit-before-ending and failing-test rules", () => {
    expectAuthorTurnRules(prompt);
  });

  it("leads with the item's current description when it changed after the author started", () => {
    const sent = withCurrentItem(
      prompt,
      currentItem({ [authorThread]: "scope-first", [reviewerThread]: "scope-edited" }),
      authorThread,
    );
    expectCurrentItemLeads(sent, prompt);
  });

  it("is unchanged when the item still says what it did when the author started", () => {
    // A note or status move leaves the scope as it was; only the reviewer's link is older.
    const item = currentItem({ [authorThread]: "scope-edited", [reviewerThread]: "scope-first" });
    expect(withCurrentItem(prompt, item, authorThread)).toBe(prompt);
  });

  it("leaves out empty sections and asks a later round to reassess", () => {
    const later = renderFixReviewPrompt({
      headSha: "a".repeat(40),
      findings: [emptyTable],
      otherReasons: [],
      branch,
      round: 2,
    });
    expect(later).not.toContain("Also blocking:");
    expect(later).toContain(
      `This is repair round 2: the earlier round did not fix it. ${REASSESS}`,
    );
  });
});

describe("otherBlockingReasons", () => {
  const check = (
    criterion: number,
    status: "verified" | "failed" | "untested",
    requirement?: string,
  ) => ({
    criterion,
    ...(requirement === undefined ? {} : { requirement }),
    status,
    evidence: `Checked criterion ${criterion}.`,
    paths: [],
  });

  it("states each unverified criterion's text and what the review found", () => {
    expect(
      otherBlockingReasons({
        blockingReasons: [
          { rule: "changes_required", description: "The verdict is changes-required." },
          { rule: "blocking_finding", description: 'Finding "empty-table" is high severity.' },
          { rule: "missing_evidence", description: 'Missing evidence: "the import test".' },
          { rule: "criterion_not_verified", description: "Criterion 2 is failed." },
          { rule: "criterion_not_verified", description: "Criterion 3 is untested." },
        ],
        review: {
          findings: [emptyTable],
          acceptance: [
            check(1, "verified", "Exports a CSV."),
            check(2, "failed", "An empty table exports its header row."),
            check(3, "untested", 'Quotes a "comma" field.'),
          ],
        },
      }),
    ).toEqual([
      "The verdict is changes-required.",
      'Missing evidence: "the import test".',
      'Criterion 2 is failed: "An empty table exports its header row.". The review found: Checked criterion 2.',
      'Criterion 3 is untested: "Quotes a \\"comma\\" field.". The review found: Checked criterion 3.',
    ]);
  });

  it("takes an integrate criterion's approved text and states criteria left unanswered", () => {
    expect(
      otherBlockingReasons({
        blockingReasons: [
          { rule: "criterion_not_verified", description: "Criterion 1 is untested." },
          { rule: "criterion_absent", description: "Criterion 3 has no acceptance entry." },
        ],
        review: {
          findings: [],
          acceptance: [check(1, "untested", "The reviewer's paraphrase."), check(2, "verified")],
        },
        criteria: [
          { criterion: 1, text: "Imports accept a header row." },
          { criterion: 2, text: "Exports accept a header row." },
          { criterion: 3, text: "Settings show the delimiter." },
        ],
      }),
    ).toEqual([
      'Criterion 1 is untested: "Imports accept a header row.". The review found: Checked criterion 1.',
      'Criterion 3 has no acceptance entry: "Settings show the delimiter.".',
    ]);
  });

  it("still names a criterion whose text the review never stated", () => {
    expect(
      otherBlockingReasons({
        blockingReasons: [
          { rule: "criterion_not_verified", description: "Criterion 1 is failed." },
        ],
        review: { findings: [], acceptance: [check(1, "failed")] },
      }),
    ).toEqual(["Criterion 1 is failed. The review found: Checked criterion 1."]);
  });

  it("states a changes-required verdict that has no finding", () => {
    const evidence = {
      blockingReasons: [
        { rule: "changes_required", description: "The verdict is changes-required." },
      ],
      review: { findings: [], acceptance: [] },
    };
    const reasons = otherBlockingReasons(evidence);
    expect(reasons).toEqual([
      "The verdict is changes-required, though the review lists no finding.",
    ]);
    expect(
      renderFixReviewPrompt({
        headSha: "a".repeat(40),
        findings: [],
        otherReasons: reasons,
        branch,
        round: 1,
      }),
    ).toContain(
      "Also blocking:\n- The verdict is changes-required, though the review lists no finding.",
    );
  });

  it("keeps the description of a rule it does not know", () => {
    expect(
      otherBlockingReasons({
        blockingReasons: [{ rule: "stale_baseline", description: "The baseline moved." }],
        review: { findings: [], acceptance: [] },
      }),
    ).toEqual(["The baseline moved."]);
  });

  it("states every rule the validator can report", () => {
    const description = (rule: FactoryReviewBlockingRule) => `Reported ${rule}.`;
    const rules = {
      changes_required: true,
      blocking_finding: false,
      missing_evidence: true,
      criterion_not_verified: true,
      criterion_absent: true,
    } satisfies Record<FactoryReviewBlockingRule, boolean>;
    for (const [rule, stated] of Object.entries(rules) as [FactoryReviewBlockingRule, boolean][]) {
      const reasons = otherBlockingReasons({
        blockingReasons: [{ rule, description: description(rule) }],
        review: { findings: [], acceptance: [] },
      });
      expect(reasons, rule).toHaveLength(stated ? 1 : 0);
    }
  });
});

describe("renderReviewFollowUpPrompt", () => {
  const repaired = receipt({ headSha: "d".repeat(40), tree: "e".repeat(40), code: 0 });
  const reply = "Fixed empty-table: the header row is always written. export-name needs no change.";
  const render = (authorResponse: string | null) =>
    renderReviewFollowUpPrompt({
      round: 2,
      branch,
      baseline,
      receipt: repaired,
      previous: { headSha: "a".repeat(40), findings: [emptyTable, naming] },
      authorResponse,
    });
  const prompt = render(reply);

  it("names the round, the new commit and both ranges", () => {
    for (const expected of [
      "Factory review round 2.",
      `\`${baseline}..${"d".repeat(40)}\``,
      `\`${"a".repeat(40)}..${"d".repeat(40)}\``,
      `Commit: ${"d".repeat(40)} (tree ${"e".repeat(40)})`,
      "exit code 0 after 123 s",
    ]) {
      expect(prompt).toContain(expected);
    }
  });

  it("carries the previous findings by id", () => {
    expect(prompt).toContain(
      [
        `Your previous findings, on ${"a".repeat(40)}:`,
        "- `empty-table` (high, required) at src/export.ts:12: An empty table exports no header row, so the CSV cannot be re-imported.",
        "- `export-name` (low) at src/export.ts: The export is named for its format only.",
      ].join("\n"),
    );
    expect(prompt).toContain("keep its id while it still applies");
  });

  it("labels the author's reply as claims to check, not evidence", () => {
    expect(prompt).toContain(
      `The author's reply to your findings. These are claims to check against the code, not evidence:\n\`\`\`text\n${reply}\n\`\`\``,
    );
    expect(prompt).toContain("Judge the code and the evidence, not claims");
  });

  it("keeps the first round's rules and asks for the review the same way", () => {
    expect(prompt).toContain("Review independently and read-only");
    expect(prompt).toContain("factory_submit_review");
    expect(prompt).toContain("```json");
  });

  it("leads with the item's current description when it changed after the reviewer started", () => {
    const sent = withCurrentItem(
      prompt,
      currentItem({ [authorThread]: "scope-first", [reviewerThread]: "scope-first" }),
      reviewerThread,
    );
    expectCurrentItemLeads(sent, prompt);
    expect(sent).toContain("Factory review round 2.");
  });

  it("is unchanged when the item still says what it did when the reviewer started", () => {
    for (const item of [
      currentItem({ [authorThread]: "scope-first", [reviewerThread]: "scope-edited" }),
      // A thread not linked to the item has no start to compare with.
      currentItem({ [authorThread]: "scope-first" }),
    ]) {
      expect(withCurrentItem(prompt, item, reviewerThread)).toBe(prompt);
    }
  });

  it("says when the author sent no reply", () => {
    for (const none of [null, "  \n"]) {
      const silent = render(none);
      expect(silent).toContain("The author sent no reply to your findings.");
      expect(silent).not.toContain("claims to check");
    }
  });

  it("cuts a long reply", () => {
    const long = render("x".repeat(9_000));
    expect(long).toContain(`${"x".repeat(8_000)}\n[reply truncated]`);
    expect(long).not.toContain("x".repeat(8_001));
  });

  it("says when the previous review had no findings", () => {
    expect(
      renderReviewFollowUpPrompt({
        round: 3,
        branch,
        baseline,
        receipt: repaired,
        previous: { headSha: "a".repeat(40), findings: [] },
        authorResponse: reply,
      }),
    ).toContain(`Your previous review of ${"a".repeat(40)} had no findings.`);
  });

  const classedSentence =
    "one entry per criterion Factory classed above, numbered as listed there, with the `checked_at` of its class";
  const itemSentence =
    "one entry per acceptance criterion of the item, numbered from 1 in the order its description gives them. When it lists none, infer them yourself";

  it("lists the classed criteria again and asks for one entry per classed criterion", () => {
    const criteria = [
      { criterion: 1, text: "An empty table exports a header row.", check: "review" as const },
      { criterion: 2, text: "The pull request names the format.", check: "pull_request" as const },
      { criterion: 3, text: "The owner opens the export.", check: "owner" as const },
    ];
    const classed = renderReviewFollowUpPrompt({
      round: 2,
      branch,
      baseline,
      receipt: repaired,
      previous: { headSha: "a".repeat(40), findings: [emptyTable] },
      authorResponse: reply,
      criteria,
    });
    expect(classed).toContain(classedSentence);
    expect(classed).toContain("Factory classed this item's criteria when the delivery started.");
    for (const { criterion, text } of criteria) {
      expect(classed).toContain(`${criterion}. ${text}`);
    }
    expect(classed).not.toContain("infer them yourself");
    expect(classed).not.toContain("in the order its description gives them");
  });

  it("asks for the item's own criteria when none were classed", () => {
    for (const criteria of [undefined, []]) {
      const unclassed = renderReviewFollowUpPrompt({
        round: 2,
        branch,
        baseline,
        receipt: repaired,
        previous: { headSha: "a".repeat(40), findings: [emptyTable] },
        authorResponse: reply,
        criteria,
      });
      expect(unclassed).toContain(itemSentence);
      expect(unclassed).not.toContain(classedSentence);
      expect(unclassed).not.toContain("Factory classed this item's criteria");
    }
  });
});

describe("repair turns across repositories", () => {
  const repositories = [
    { name: "api", path: "api" },
    { name: "web", path: "web" },
  ];
  const list = [
    `This delivery spans 2 repositories, each a worktree in this workspace with branch \`${branch}\` already checked out. Each by its name, with its path from the project folder where that differs:`,
    "- `api`",
    "- `web`",
    "Commit in each repository you change, on the branch already checked out there, and switch no branch. Leave the repositories you do not need to change alone. Change no file outside them: those are links to the owner's own files, and no commit holds them.",
  ].join("\n");
  const inWeb: FactoryReviewFinding = { ...emptyTable, repository: "web" };
  const inProject: FactoryReviewFinding = { ...naming, repository: "" };

  it("carries the author's list in a fix-verify turn, also under project rules", () => {
    for (const rulesOverride of [undefined, "Project rules."]) {
      const prompt = renderFixVerifyPrompt({
        receipt: receipt(),
        tail,
        branch,
        round: 1,
        rulesOverride,
        repositories,
      });
      expect(prompt).toContain(list);
    }
  });

  it("carries the list in a fix-review turn, and each finding names its repository", () => {
    const prompt = renderFixReviewPrompt({
      headSha: "a".repeat(40),
      findings: [inWeb, inProject],
      otherReasons: [],
      branch,
      round: 1,
      repositories,
    });
    expect(prompt).toContain(list);
    expect(prompt).toContain(
      [
        "Findings to fix:",
        "- `empty-table` (high, required) at src/export.ts:12 in repository web: An empty table exports no header row, so the CSV cannot be re-imported.",
        "- `export-name` (low) at src/export.ts in the project folder: The export is named for its format only.",
      ].join("\n"),
    );
  });

  it("carries the list in a fix-commit turn, also under project rules", () => {
    for (const rulesOverride of [undefined, "Project rules."]) {
      const prompt = renderFixCommitPrompt({
        problems: ["In repository web: Worktree has uncommitted or untracked changes."],
        branch,
        baseline,
        checkpoint: null,
        rulesOverride,
        repositories,
      });
      expect(prompt).toContain(list);
    }
  });

  it("names each changed repository again in a later review round, and its findings' repositories", () => {
    const prompt = renderReviewFollowUpPrompt({
      round: 2,
      branch,
      baseline,
      receipt: receipt({ headSha: "d".repeat(40), code: 0 }),
      previous: { headSha: "a".repeat(40), findings: [inWeb] },
      authorResponse: null,
      repositories: [
        { name: "api", path: "/t3/worktrees/alpha/api", baseline, headSha: baseline },
        { name: "web", path: "/t3/worktrees/alpha/web", baseline, headSha: "f".repeat(40) },
      ],
    });
    expect(prompt).toContain(
      `- \`web\` at \`/t3/worktrees/alpha/web\`: began at ${baseline}, head ${"f".repeat(40)}, so its commits are \`${baseline}..${"f".repeat(40)}\`\nUnchanged: \`api\`.`,
    );
    expect(prompt).toContain("at src/export.ts:12 in repository web:");
    expect(prompt).toContain('"repository": "api",');
    expect(prompt).not.toContain(`\`${baseline}..${"d".repeat(40)}\``);
  });

  it("renders every repair turn of a project of one repository as it always has", () => {
    const fixVerify = renderFixVerifyPrompt({ receipt: receipt(), tail, branch, round: 2 });
    const fixReview = renderFixReviewPrompt({
      headSha: "a".repeat(40),
      findings: [emptyTable, naming],
      otherReasons: ["Criterion 2 is untested."],
      branch,
      round: 1,
    });
    const fixCommit = renderFixCommitPrompt({
      problems: ["No commit was added since the baseline."],
      branch,
      baseline,
      checkpoint: null,
    });
    const followUp = renderReviewFollowUpPrompt({
      round: 2,
      branch,
      baseline,
      receipt: receipt({ headSha: "d".repeat(40), code: 0 }),
      previous: { headSha: "a".repeat(40), findings: [emptyTable] },
      authorResponse: "Fixed it.",
    });
    for (const prompt of [fixVerify, fixReview, fixCommit, followUp]) {
      expect(prompt).not.toContain("This delivery spans");
      expect(prompt).not.toContain("across the repositories");
    }
    expect(fixVerify).toMatchInlineSnapshot(`
      "Factory verified commit aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa on branch \`work/fd-aaaaaa\` and the check failed: exit code 1 after 123 s.
      Command: \`vp test run\`

      The end of its output:
      \`\`\`text
      FAIL src/export.test.ts > exports a header row
      AssertionError: expected 1 to be 2
      \`\`\`

      Your task: find why this check fails and fix it in this worktree, then stop.

      If you cannot go further without something only the owner can decide or supply (a choice the item leaves open, an approval, credentials, an asset), commit no workaround: call the \`factory_ask_owner\` tool once with your questions, each with the options you see, then end your turn. The delivery waits for the owner, and their answer comes back to you as your next turn.

      Rules:
      - This is repair round 2: the earlier round did not fix it. Reassess the root cause before you change code again, and do not repeat a fix that did not work.
      - Fix the cause, not the symptom. Never weaken, skip or delete checks or tests, and never adjust expected results to hide a bug.
      - Add or update durable regression tests for what you fix.
      - Make sure each new test fails without its change: run it against the code before your change and watch it fail for the reason it checks. Rework a test that passes there; it proves nothing.
      - When the item asks you to say or state something, such as whether another client is affected, check it in the code first, then put the answer in a file this branch changes: a test that proves it where one can, otherwise the doc that owns the subject. A commit message or your summary alone does not count, and never add an empty commit.
      - Run focused checks while you work. Once your work is ready, run the project's verify command \`vp test run\` in the foreground, fix what it reports, and commit only after it passes; the server runs it again after you finish. If you cannot run it, say so and why in your summary.
      - Before you commit, find the test files that import or mock what you changed (search for the changed module, service or method name) and run them in the foreground too; the project's verification runs only the tests beside the files you changed. When you add a method to a service, update every test mock of that service that reaches it. Fix a test your change broke: change the test only where this task asks for the new behavior, otherwise fix the code.
      - Run checks in the foreground and wait for their results. Factory reads the branch the moment your turn ends, whatever is still running, and marking background work as awaited with \`t3_background_wait\` does not hold the turn open. When a check ends up in the background, run it again in the foreground with the longest time limit your shell allows, in smaller parts when it does not fit; never end your turn planning to pick a result up later. When a check still cannot finish inside the turn, commit and say in your summary which check was not seen to pass.
      - Commit your work before you end your turn; work left uncommitted is not delivered.
      - Work on \`work/fd-aaaaaa\`: never push, merge, switch branches, edit outside this worktree or rewrite existing commits.
      - Commit with Conventional Commits (\`type(scope): summary\`) and leave the worktree clean: nothing staged, modified or untracked.
      - Never name an AI agent, model or provider in commits, and add no AI attribution (Generated-by, Assisted-by, generated with, AI co-authors).
      - Stop and say so when you need credentials you do not have or a decision only the owner can make.

      Reply with the cause you found, what you changed and the committed tests that cover it."
    `);
    expect(fixReview).toMatchInlineSnapshot(`
      "An independent review of commit aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa on branch \`work/fd-aaaaaa\` requires changes before it can be accepted.

      Findings to fix:
      - \`empty-table\` (high, required) at src/export.ts:12: An empty table exports no header row, so the CSV cannot be re-imported.
      - \`export-name\` (low) at src/export.ts: The export is named for its format only.

      Also blocking:
      - Criterion 2 is untested.

      Your task: address each of these in this worktree, then stop. If you are sure a finding is wrong, leave that code as it is and say why, with evidence.

      If you cannot go further without something only the owner can decide or supply (a choice the item leaves open, an approval, credentials, an asset), commit no workaround: call the \`factory_ask_owner\` tool once with your questions, each with the options you see, then end your turn. The delivery waits for the owner, and their answer comes back to you as your next turn.

      Rules:
      - Fix the cause, not the symptom. Never weaken, skip or delete checks or tests, and never adjust expected results to hide a bug.
      - Add or update durable regression tests for what you fix.
      - Make sure each new test fails without its change: run it against the code before your change and watch it fail for the reason it checks. Rework a test that passes there; it proves nothing.
      - When the item asks you to say or state something, such as whether another client is affected, check it in the code first, then put the answer in a file this branch changes: a test that proves it where one can, otherwise the doc that owns the subject. A commit message or your summary alone does not count, and never add an empty commit.
      - Run focused checks while you work. The server verifies the commit again after your turn.
      - Before you commit, find the test files that import or mock what you changed (search for the changed module, service or method name) and run them in the foreground too; the project's verification runs only the tests beside the files you changed. When you add a method to a service, update every test mock of that service that reaches it. Fix a test your change broke: change the test only where this task asks for the new behavior, otherwise fix the code.
      - Run checks in the foreground and wait for their results. Factory reads the branch the moment your turn ends, whatever is still running, and marking background work as awaited with \`t3_background_wait\` does not hold the turn open. When a check ends up in the background, run it again in the foreground with the longest time limit your shell allows, in smaller parts when it does not fit; never end your turn planning to pick a result up later. When a check still cannot finish inside the turn, commit and say in your summary which check was not seen to pass.
      - Commit your work before you end your turn; work left uncommitted is not delivered.
      - Work on \`work/fd-aaaaaa\`: never push, merge, switch branches, edit outside this worktree or rewrite existing commits.
      - Commit with Conventional Commits (\`type(scope): summary\`) and leave the worktree clean: nothing staged, modified or untracked.
      - Never name an AI agent, model or provider in commits, and add no AI attribution (Generated-by, Assisted-by, generated with, AI co-authors).
      - Stop and say so when you need credentials you do not have or a decision only the owner can make.

      Finish with a reply that goes through the findings by id: what you changed for each and the committed tests that cover it, or why it needs no change. The reviewer checks your reply against the code."
    `);
    expect(fixCommit).toMatchInlineSnapshot(`
      "Factory checked branch \`work/fd-aaaaaa\` after your turn and found these problems:
      - No commit was added since the baseline.

      Fix only these problems, then stop:
      - Work on \`work/fd-aaaaaa\`: check it out again if the worktree left it, switch to no other branch, and never push or merge.
      - Commit any remaining changes with a Conventional Commit subject (\`type(scope): summary\`) and leave the worktree clean.
      - To repair a commit message or identity, amend or reword only commits after bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb; never rewrite earlier commits.
      - Never name an AI agent, model or provider in commits, and add no AI attribution.

      Reply with what you changed."
    `);
    expect(followUp).toMatchInlineSnapshot(`
      "Factory review round 2. The author worked on your previous review on branch \`work/fd-aaaaaa\`, and the server verified the branch again.

      Your task: review the work again, the commits in \`bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb..dddddddddddddddddddddddddddddddddddddddd\`, and check what changed since the commit you last reviewed in \`aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa..dddddddddddddddddddddddddddddddddddddddd\`.

      The server verified this commit:
      - Command: \`vp test run\`
      - Commit: dddddddddddddddddddddddddddddddddddddddd (tree cccccccccccccccccccccccccccccccccccccccc)
      - Result: exit code 0 after 123 s, from 2026-10-24T10:00:00.000Z to 2026-10-24T10:02:03.000Z

      Your previous findings, on aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:
      - \`empty-table\` (high, required) at src/export.ts:12: An empty table exports no header row, so the CSV cannot be re-imported.

      The author's reply to your findings. These are claims to check against the code, not evidence:
      \`\`\`text
      Fixed it.
      \`\`\`

      Recheck every previous finding: keep its id while it still applies, and leave it out once the code fixes it. Report new problems as new findings with new ids.

      Rules:
      - Review independently and read-only: change no file, stage or commit nothing, and switch no branch. The server refuses a review once the code under review changes.
      - Judge the code and the evidence, not claims in commit messages, comments or summaries.
      - A passing command alone does not prove a behavior: check that tests exercise each criterion.
      - Make every finding actionable and causal: name the cause and its consequence, with the file and line.
      - Do not invent findings, requirements or evidence; report only what you can point to.
      - Leave the Work item's status alone; Factory updates it.

      The review's fields:
      - \`verdict\`: "pass" only when nothing should block this commit, otherwise "changes-required".
      - \`findings\`: each with a short stable \`id\` (letters, digits, \`.\`, \`_\`, \`-\`), a \`severity\` of "high", "medium" or "low", \`required\` (whether the commit must change for it), the repository-relative \`file\`, the \`line\` or null, and the causal \`detail\`.
      - \`acceptance\`: one entry per acceptance criterion of the item, numbered from 1 in the order its description gives them. When it lists none, infer them yourself: the few observable behaviors it asks for, at most five, each one a test can check. Each has the \`requirement\`, the criterion in one sentence, a \`status\` of "verified", "failed" or "untested", the \`evidence\` you checked, and \`paths\`: repository-relative files in this worktree that prove it, such as its tests. Mark a criterion verified only with such evidence, at least one of its paths a file this branch changed. The owner reads each \`requirement\` in the pull request to see how the item was understood. A \`requirement\` names no AI agent, model or provider, not even inside a file name, scope value or domain. Only on a criterion no change to this branch can meet, because only the owner can decide or supply what it needs (a choice the item leaves to them, an approval, an asset), add \`owner_decision\`: what the owner must decide or supply, with the options you see. When those criteria are all that block the commit, Factory asks the owner instead of sending the author another round.
      - \`checked_at\` on each acceptance entry: the class Factory gave the criterion when the delivery started, as the first message of this review lists them: "review", "pull_request" or "owner". A criterion it gave no class is "review". A review that gives a criterion another class is refused. Only "review" criteria block the commit; leave the others at the status you found, usually untested, and pass when nothing else blocks. On a "pull_request" criterion put in \`evidence\` the note the pull request must carry, in the author's words where it gave one, and Factory writes it into the body and checks it there; on an "owner" criterion put in \`evidence\` what the author reported for it, such as its real-client pass, and Factory leaves it for the owner. Their \`evidence\` is published, so it names no AI agent, model or provider.
      - \`missing_evidence\`: what you needed to judge the work and could not find; empty when nothing is missing. Every entry blocks the commit. The requirement text above is complete, so a task file absent from this worktree is not missing evidence. The server's verify result above is established, so not running the command again yourself is not missing evidence either.

      Submit your review. Plan mode allows the \`factory_submit_review\` tool, and calling it is how this review ends. Write no plan file and do not call ExitPlanMode.
      1. Call the \`factory_submit_review\` tool once with the review as its \`review\` argument. If it reports problems, correct them and call it again.
      2. End your final message with the same review as JSON in one fenced \`\`\`json block, shaped like this:

      \`\`\`json
      {
        "verdict": "changes-required",
        "findings": [
          {
            "id": "empty-input-crash",
            "severity": "high",
            "required": true,
            "file": "src/module.ts",
            "line": 42,
            "detail": "The cause, and the consequence it has."
          }
        ],
        "acceptance": [
          {
            "criterion": 1,
            "requirement": "The criterion in one sentence.",
            "status": "verified",
            "checked_at": "review",
            "evidence": "What shows the criterion is met.",
            "paths": ["src/module.test.ts"]
          }
        ],
        "missing_evidence": []
      }
      \`\`\`"
    `);
  });
});

import { ThreadId } from "@t3tools/contracts";
import type { FactoryVerifyReceipt } from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { describe, expect, it } from "vite-plus/test";

import type { FactoryReviewBlockingRule } from "../review/validate.ts";
import {
  CHECKS_IN_FOREGROUND,
  COMMIT_BEFORE_ENDING,
  DEPENDENT_TESTS,
  renderAuthorPrompt,
  STATEMENT_IN_A_FILE,
  TEST_FAILS_WITHOUT_CHANGE,
} from "./author.ts";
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

describe("repairRules", () => {
  it("has a repair turn put a statement the item asks for in a file, never only a commit message", () => {
    for (const round of [1, 2]) {
      expect(repairRules({ branch, round })).toContain(
        "\n- When the item asks you to say or state something, such as whether another client is affected, check it in the code first, then put the answer in a file this branch changes: a test that proves it where one can, otherwise the doc that owns the subject. A commit message or your summary alone does not count, and never add an empty commit.\n",
      );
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
});

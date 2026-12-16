import { FactoryReview } from "@t3tools/contracts/fd/factory";
import type { FactoryFindingSeverity } from "@t3tools/contracts/fd/factory";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { ownerDecisions, validateReview } from "./validate.ts";
import type { FactoryReviewBlockingRule, FactoryReviewContext } from "./validate.ts";

const decodeReview = Schema.decodeUnknownSync(FactoryReview);

type Finding = FactoryReview["findings"][number];
type Check = FactoryReview["acceptance"][number];

const finding = (overrides: Partial<Finding> = {}): Finding => ({
  id: "f1",
  severity: "low",
  required: false,
  file: "apps/server/src/a.ts",
  line: 12,
  detail: "The guard reads a stale value, so a retry runs twice.",
  ...overrides,
});

const check = (criterion: number, overrides: Partial<Check> = {}): Check => ({
  criterion,
  requirement: `Criterion ${criterion} holds.`,
  status: "verified",
  evidence: "The focused test covers it.",
  paths: ["apps/server/src/a.test.ts"],
  ...overrides,
});

/** Decoded like a submission, so every case is a review the schema accepts. */
const review = (overrides: Partial<FactoryReview> = {}): FactoryReview =>
  decodeReview({
    verdict: "pass",
    findings: [],
    acceptance: [check(1), check(2)],
    missing_evidence: [],
    ...overrides,
  });

const planned: FactoryReviewContext = { criteriaCount: 2, blockingSeverities: ["high"] };
const singleItem: FactoryReviewContext = { criteriaCount: null, blockingSeverities: ["high"] };

describe("validateReview", () => {
  it("passes a review with no blocking cause and counts its findings by severity", () => {
    const passing = review({
      findings: [
        finding({ id: "f1", severity: "medium" }),
        finding({ id: "f2", severity: "low" }),
        finding({ id: "f3", severity: "low", line: null }),
      ],
    });
    expect(validateReview(passing, planned)).toEqual({
      status: "passing",
      findings: { high: 0, medium: 1, low: 2 },
    });
  });

  it("passes a single-item review without planned criteria", () => {
    expect(validateReview(review({ acceptance: [check(1)] }), singleItem)).toEqual({
      status: "passing",
      findings: { high: 0, medium: 0, low: 0 },
    });
    expect(validateReview(review({ acceptance: [] }), singleItem)).toEqual({
      status: "passing",
      findings: { high: 0, medium: 0, low: 0 },
    });
  });

  const blockingCases: ReadonlyArray<{
    readonly name: string;
    readonly review: FactoryReview;
    readonly context: FactoryReviewContext;
    readonly rule: FactoryReviewBlockingRule;
    readonly description: string;
  }> = [
    {
      name: "a changes-required verdict",
      review: review({ verdict: "changes-required" }),
      context: planned,
      rule: "changes_required",
      description: "The verdict is changes-required.",
    },
    {
      name: "a high finding when only high blocks",
      review: review({ findings: [finding({ id: "race", severity: "high" })] }),
      context: planned,
      rule: "blocking_finding",
      description: 'Finding "race" is high severity at apps/server/src/a.ts:12.',
    },
    {
      name: "a medium finding when high and medium block",
      review: review({ findings: [finding({ id: "naming", severity: "medium", line: null })] }),
      context: { ...planned, blockingSeverities: ["high", "medium"] },
      rule: "blocking_finding",
      description: 'Finding "naming" is medium severity at apps/server/src/a.ts.',
    },
    {
      name: "a missing evidence entry",
      review: review({ missing_evidence: ["No test drives the retry path."] }),
      context: planned,
      rule: "missing_evidence",
      description: 'Missing evidence: "No test drives the retry path.".',
    },
    {
      name: "a failed criterion",
      review: review({ acceptance: [check(1), check(2, { status: "failed" })] }),
      context: planned,
      rule: "criterion_not_verified",
      description: "Criterion 2 is failed.",
    },
    {
      name: "an untested criterion",
      review: review({ acceptance: [check(1, { status: "untested" }), check(2)] }),
      context: planned,
      rule: "criterion_not_verified",
      description: "Criterion 1 is untested.",
    },
    {
      name: "an untested entry of a single item",
      review: review({ acceptance: [check(1, { status: "untested" })] }),
      context: singleItem,
      rule: "criterion_not_verified",
      description: "Criterion 1 is untested.",
    },
    {
      name: "a planned criterion with no entry",
      review: review({ acceptance: [check(1)] }),
      context: planned,
      rule: "criterion_absent",
      description: "Criterion 2 has no acceptance entry.",
    },
  ];

  it.each(blockingCases)("blocks on $name alone", (testCase) => {
    expect(validateReview(testCase.review, testCase.context)).toEqual({
      status: "blocking",
      reasons: [{ rule: testCase.rule, description: testCase.description }],
      findings: expect.any(Object),
    });
  });

  it.each([
    { severity: "medium", blockingSeverities: ["high"] },
    { severity: "low", blockingSeverities: ["high", "medium"] },
  ] satisfies ReadonlyArray<{
    severity: FactoryFindingSeverity;
    blockingSeverities: FactoryFindingSeverity[];
  }>)(
    "does not block on a $severity finding when $blockingSeverities block",
    ({ severity, blockingSeverities }) => {
      const result = validateReview(review({ findings: [finding({ severity })] }), {
        ...planned,
        blockingSeverities,
      });
      expect(result.status).toBe("passing");
    },
  );

  it("lists every blocking reason with the severity counts", () => {
    const result = validateReview(
      review({
        verdict: "changes-required",
        findings: [
          finding({ id: "a", severity: "high" }),
          finding({ id: "b", severity: "medium" }),
          finding({ id: "c", severity: "high" }),
        ],
        acceptance: [check(1, { status: "failed" })],
        missing_evidence: ["x".repeat(500)],
      }),
      { criteriaCount: 3, blockingSeverities: ["high"] },
    );
    expect(result.status).toBe("blocking");
    if (result.status !== "blocking") return;
    expect(result.reasons.map((reason) => reason.rule)).toEqual([
      "changes_required",
      "blocking_finding",
      "blocking_finding",
      "missing_evidence",
      "criterion_not_verified",
      "criterion_absent",
      "criterion_absent",
    ]);
    expect(result.findings).toEqual({ high: 2, medium: 1, low: 0 });
    // Free text from the reviewer is clipped, so a reason stays short.
    expect(result.reasons.every((reason) => reason.description.length <= 200)).toBe(true);
  });
});

describe("validateReview structural problems", () => {
  it("reports a duplicate finding id as invalid, naming the id", () => {
    const result = validateReview(
      review({
        verdict: "changes-required",
        findings: [
          finding({ id: "dup", severity: "high" }),
          finding({ id: "ok" }),
          finding({ id: "dup" }),
        ],
      }),
      planned,
    );
    expect(result).toEqual({
      status: "invalid",
      problems: [
        {
          rule: "duplicate_finding_id",
          description: 'Finding id "dup" is used 2 times; give each finding its own id.',
        },
      ],
    });
  });

  it("reports a repeated criterion number as invalid, naming the number", () => {
    const result = validateReview(
      review({ acceptance: [check(1), check(2), check(2, { status: "failed" })] }),
      planned,
    );
    expect(result).toEqual({
      status: "invalid",
      problems: [
        {
          rule: "repeated_criterion",
          description: "Criterion 2 has 2 acceptance entries; submit one per criterion.",
        },
      ],
    });
  });

  it("reports a repeated criterion of a single item as invalid", () => {
    const result = validateReview(review({ acceptance: [check(1), check(1)] }), singleItem);
    expect(result.status).toBe("invalid");
  });

  it("reports a criterion number past the planned count as invalid, naming the number", () => {
    const result = validateReview(review({ acceptance: [check(1), check(2), check(3)] }), planned);
    expect(result).toEqual({
      status: "invalid",
      problems: [
        {
          rule: "criterion_out_of_range",
          description: "Criterion 3 is outside 1..2; the task has 2 acceptance criteria.",
        },
      ],
    });
  });

  it("accepts any criterion number when no criteria are planned", () => {
    const result = validateReview(review({ acceptance: [check(7)] }), singleItem);
    expect(result.status).toBe("passing");
  });

  it("reports a single-item entry without a requirement as invalid, naming its criterion", () => {
    const { requirement: _omitted, ...unstated } = check(2);
    const result = validateReview(review({ acceptance: [check(1), unstated] }), singleItem);
    expect(result).toEqual({
      status: "invalid",
      problems: [
        {
          rule: "requirement_missing",
          description:
            "Criterion 2 has no requirement; state the criterion it checks in one sentence.",
        },
      ],
    });
  });

  it("accepts a planned entry without a requirement, since the plan states its criteria", () => {
    const { requirement: _omitted, ...unstated } = check(1);
    const result = validateReview(review({ acceptance: [unstated, check(2)] }), planned);
    expect(result.status).toBe("passing");
  });

  const namedProblem = {
    rule: "requirement_names_ai_tool",
    description:
      "Criterion 2's requirement names an AI agent, model or provider, which Factory never publishes; restate it without that name, including in a file name, scope value or domain.",
  };

  it("reports a single-item requirement that names an AI tool as invalid, naming its criterion", () => {
    const named = check(2, { requirement: "The claude scope stays enabled." });
    const result = validateReview(review({ acceptance: [check(1), named] }), singleItem);
    expect(result).toEqual({ status: "invalid", problems: [namedProblem] });
  });

  it("reports a planned requirement that names an AI tool as invalid, naming its criterion", () => {
    const named = check(2, { requirement: "Requests reach openai.com through the proxy." });
    const result = validateReview(review({ acceptance: [check(1), named] }), planned);
    expect(result).toEqual({ status: "invalid", problems: [namedProblem] });
  });

  it("accepts a requirement that mentions an everyday cursor", () => {
    const cursor = check(2, { requirement: "Store the pagination cursor in the page state." });
    for (const context of [planned, singleItem]) {
      expect(validateReview(review({ acceptance: [check(1), cursor] }), context).status).toBe(
        "passing",
      );
    }
  });

  it("reports every structural problem together", () => {
    const result = validateReview(
      review({
        findings: [finding({ id: "a" }), finding({ id: "a" })],
        acceptance: [check(1), check(1), check(4, { requirement: "The gemini doc is linked." })],
      }),
      planned,
    );
    expect(result.status === "invalid" && result.problems.map((problem) => problem.rule)).toEqual([
      "duplicate_finding_id",
      "repeated_criterion",
      "criterion_out_of_range",
      "requirement_names_ai_tool",
    ]);
  });
});

describe("criteria classed when the delivery started", () => {
  const classed: FactoryReviewContext = {
    ...planned,
    criteriaCount: 3,
    criterionClasses: [
      { criterion: 1, check: "review" },
      { criterion: 2, check: "owner" },
      { criterion: 3, check: "pull_request" },
    ],
  };
  const realClient = check(2, {
    status: "untested",
    evidence: "The author reports a real web client pass.",
    paths: [],
    checked_at: "owner",
  });
  const prNote = check(3, {
    status: "untested",
    evidence: "Mobile is not covered; a follow-up item tracks it.",
    paths: [],
    checked_at: "pull_request",
  });

  it("passes a review whose only unverified criteria are classed for the owner or the pull request", () => {
    expect(validateReview(review({ acceptance: [check(1), realClient, prNote] }), classed)).toEqual(
      {
        status: "passing",
        findings: { high: 0, medium: 0, low: 0 },
      },
    );
  });

  it("still blocks on an unverified criterion classed for review", () => {
    const result = validateReview(
      review({ acceptance: [check(1, { status: "untested" }), realClient, prNote] }),
      classed,
    );
    expect(result.status === "blocking" && result.reasons.map(({ rule }) => rule)).toEqual([
      "criterion_not_verified",
    ]);
  });

  it("refuses a review that gives a criterion another class than the delivery's", () => {
    const relabelled = check(1, { status: "untested", paths: [], checked_at: "owner" });
    const result = validateReview(
      review({ acceptance: [relabelled, realClient, prNote] }),
      classed,
    );
    expect(result.status === "invalid" && result.problems).toEqual([
      {
        rule: "criterion_class_mismatch",
        description:
          'Criterion 1 is classed "review" for this delivery since it started; set its checked_at to "review".',
      },
    ]);
    // Leaving the owner's criterion to review is refused too, so its class never drifts.
    const dropped = check(2, { status: "untested", paths: [] });
    expect(
      validateReview(review({ acceptance: [check(1), dropped, prNote] }), classed).status,
    ).toBe("invalid");
  });

  it("refuses a class on a review without classes: every criterion is review's", () => {
    const result = validateReview(review({ acceptance: [check(1), realClient] }), planned);
    expect(result.status === "invalid" && result.problems.map(({ rule }) => rule)).toEqual([
      "criterion_class_mismatch",
    ]);
  });

  it("refuses published evidence that names an AI tool", () => {
    const named = check(3, { ...prNote, evidence: "Checked by hand in Claude Code." });
    const result = validateReview(review({ acceptance: [check(1), realClient, named] }), classed);
    expect(result.status === "invalid" && result.problems.map(({ rule }) => rule)).toEqual([
      "evidence_names_ai_tool",
    ]);
  });

  it("asks the owner only about unmet criteria classed for review", () => {
    const decided = check(3, {
      status: "failed",
      evidence: "Only the owner can pick the copy.",
      owner_decision: "Pick the button copy.",
    });
    const context: FactoryReviewContext = {
      ...classed,
      criterionClasses: [
        { criterion: 2, check: "owner" },
        { criterion: 3, check: "review" },
      ],
    };
    const judged = review({ acceptance: [check(1), realClient, decided] });
    const validation = validateReview(judged, context);
    if (validation.status !== "blocking") throw new Error("Expected a blocking review.");
    expect(ownerDecisions(judged, validation.reasons)).toEqual([
      "Criterion 3 (Criterion 3 holds.): Pick the button copy.",
    ]);
  });
});

describe("ownerDecisions", () => {
  const blockingReasons = (judged: FactoryReview) => {
    const validation = validateReview(judged, planned);
    if (validation.status !== "blocking") throw new Error(`Expected a blocking review.`);
    return validation.reasons;
  };
  const ownerOnly = check(2, {
    status: "failed",
    evidence: "Only the owner can capture approved screenshots.",
    owner_decision: "Add approved PNGs, or move the screenshots to their own item.",
  });

  it("lists the decisions when every unmet criterion is the owner's", () => {
    const judged = review({ acceptance: [check(1), ownerOnly] });
    expect(ownerDecisions(judged, blockingReasons(judged))).toEqual([
      "Criterion 2 (Criterion 2 holds.): Add approved PNGs, or move the screenshots to their own item.",
    ]);
  });

  it("lists none while an unmet criterion is the author's to fix", () => {
    const judged = review({ acceptance: [check(1, { status: "failed" }), ownerOnly] });
    expect(ownerDecisions(judged, blockingReasons(judged))).toBeUndefined();
  });

  it("lists none while another cause also blocks the review", () => {
    const judged = review({
      acceptance: [check(1), ownerOnly],
      findings: [finding({ severity: "high", required: true })],
    });
    expect(ownerDecisions(judged, blockingReasons(judged))).toBeUndefined();
  });
});

describe("findings in a workspace of several repositories", () => {
  const workspace: FactoryReviewContext = {
    criteriaCount: null,
    blockingSeverities: ["high"],
    repositories: ["", "api", "web"],
  };

  it("keeps the same relative path in two repositories as two findings, each named by its repository", () => {
    const twoPlaces = review({
      verdict: "changes-required",
      findings: [
        finding({ id: "api-guard", severity: "high", repository: "api", file: "src/a.ts" }),
        finding({ id: "web-guard", severity: "high", repository: "web", file: "src/a.ts" }),
      ],
      acceptance: [check(1)],
    });
    expect(validateReview(twoPlaces, workspace)).toEqual({
      status: "blocking",
      reasons: [
        { rule: "changes_required", description: "The verdict is changes-required." },
        {
          rule: "blocking_finding",
          description: 'Finding "api-guard" is high severity at src/a.ts:12 in repository api.',
        },
        {
          rule: "blocking_finding",
          description: 'Finding "web-guard" is high severity at src/a.ts:12 in repository web.',
        },
      ],
      findings: { high: 2, medium: 0, low: 0 },
    });
  });

  it("names the project folder when it is one of the repositories", () => {
    const inProject = review({
      findings: [finding({ severity: "high", repository: "", file: "README.md", line: null })],
      acceptance: [check(1)],
    });
    expect(validateReview(inProject, workspace)).toMatchObject({
      status: "blocking",
      reasons: [
        {
          rule: "blocking_finding",
          description: 'Finding "f1" is high severity at README.md in the project folder.',
        },
      ],
    });
  });

  it("refuses a finding that names a repository the delivery does not have", () => {
    const unknown = review({
      findings: [finding({ repository: "mobile", file: "src/a.ts" })],
      acceptance: [check(1)],
    });
    expect(validateReview(unknown, workspace)).toEqual({
      status: "invalid",
      problems: [
        {
          rule: "finding_repository_unknown",
          description:
            'Finding "f1" names repository "mobile", which this delivery does not have; name one of "", "api", "web".',
        },
      ],
    });
  });

  it("refuses a finding that names no repository", () => {
    const unnamed = review({ findings: [finding()], acceptance: [check(1)] });
    expect(validateReview(unnamed, workspace)).toEqual({
      status: "invalid",
      problems: [
        {
          rule: "finding_repository_missing",
          description:
            'Finding "f1" names no repository; set its repository to the one its file is in: "", "api", "web".',
        },
      ],
    });
  });

  it("refuses a path that is inside another repository nested in the one it names", () => {
    const nested = review({
      findings: [finding({ repository: "", file: "web/src/a.ts" })],
      acceptance: [check(1)],
    });
    expect(validateReview(nested, workspace)).toEqual({
      status: "invalid",
      problems: [
        {
          rule: "finding_path_outside_repository",
          description:
            'Finding "f1" puts "web/src/a.ts" in repository "", but that path is inside repository "web"; name that repository and the path relative to it.',
        },
      ],
    });
    // A name that only starts like a nested repository's is the project folder's own.
    const sibling = review({
      findings: [finding({ repository: "", file: "website/a.ts" })],
      acceptance: [check(1)],
    });
    expect(validateReview(sibling, workspace).status).toBe("passing");
  });

  it("refuses a repository path the schema refuses as an invalid path", () => {
    expect(() =>
      review({ findings: [finding({ repository: "../outside" })], acceptance: [check(1)] }),
    ).toThrow();
  });

  it("refuses a finding that names a repository in a project of one", () => {
    const named = review({
      findings: [finding({ repository: "api" })],
      acceptance: [check(1)],
    });
    expect(validateReview(named, singleItem)).toEqual({
      status: "invalid",
      problems: [
        {
          rule: "finding_repository_unknown",
          description:
            'Finding "f1" names repository "api", but this delivery is one repository; leave its repository out.',
        },
      ],
    });
  });
});

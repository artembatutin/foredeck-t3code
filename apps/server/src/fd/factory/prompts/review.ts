import type { FactoryVerifyReceipt } from "@t3tools/contracts/fd/factory";

import type { FactoryDoneReport } from "../pipeline/state.ts";
import { classedCriteriaLines, type FactoryClassedCriterion } from "../review/criteriaClasses.ts";

import { type FactoryAuthorItem, factoryThreadTitle, itemSections } from "./author.ts";
import { type FactoryReviewedRepository, reviewWorkspaceTask } from "./repositories.ts";

/**
 * The reviewer's messages: the first turn of a review, and the one retry after an invalid
 * submission. Pure, so the exact text a reviewer receives is tested rather than inferred.
 */

/**
 * What a first-round reviewer reads: the item and the verified commit. Nothing from the author
 * thread, so the review never starts from the author's account of its own work, except a report
 * that the item is already done, which is all there is to judge and is put as a claim to check.
 */
export interface FactoryReviewPromptInput {
  readonly item: FactoryAuthorItem;
  readonly branch: string;
  /** The task baseline; the review covers `baseline..receipt.headSha`. */
  readonly baseline: string;
  /** The server's passing verify run of the commit under review. */
  readonly receipt: FactoryVerifyReceipt;
  /** The project reviewer this review runs as; absent for the built-in code review. */
  readonly reviewer?: { readonly name: string; readonly instructions: string };
  /**
   * What the open pull request's own checks say of the work, such as the issues SonarQube
   * flags. Absent on a first review, which runs before the pull request exists.
   */
  readonly pullRequestEvidence?: string | undefined;
  /** The author's report that the item is already done, with no commit of its own. */
  readonly doneReport?: FactoryDoneReport | undefined;
  /** The item's criteria as classed when the delivery started; none when it has none. */
  readonly criteria?: ReadonlyArray<FactoryClassedCriterion> | undefined;
  /**
   * A project of several repositories: each one, in the delivery's order. Absent for a project of
   * one repository, whose review covers `baseline..receipt.headSha`.
   */
  readonly repositories?: ReadonlyArray<FactoryReviewedRepository> | undefined;
}

/** `Review: <title> · <key>`, or `<reviewer> review: <title> · <key>`, cut to the title limit. */
export const reviewThreadTitle = (
  item: Pick<FactoryAuthorItem, "key" | "title">,
  reviewer?: string,
): string => factoryThreadTitle(item, reviewer === undefined ? "Review: " : `${reviewer} review: `);

const RULES = [
  "Review independently and read-only: change no file, stage or commit nothing, and switch no branch. The server refuses a review once the code under review changes.",
  "Judge the code and the evidence, not claims in commit messages, comments or summaries.",
  "A passing command alone does not prove a behavior: check that tests exercise each criterion.",
  "Make every finding actionable and causal: name the cause and its consequence, with the file and line.",
  "Do not invent findings, requirements or evidence; report only what you can point to.",
  "Leave the Work item's status alone; Factory updates it.",
];

/** The criteria an item's review covers, numbered as its description gives them. */
const ITEM_CRITERIA =
  "one entry per acceptance criterion of the item, numbered from 1 in the order its description gives them. When it lists none, infer them yourself: the few observable behaviors it asks for, at most five, each one a test can check";

/** Where a finding is, in one repository or in a workspace of several. */
const FINDING_FILE = "the repository-relative `file`";
const WORKSPACE_FINDING_FILE =
  'the `repository` it is in, by its path as listed above ("" for the project folder), the `file` relative to that repository';

/** The files that prove a criterion, in one repository or in a workspace of several. */
const EVIDENCE_PATHS =
  "repository-relative files in this worktree that prove it, such as its tests";
const WORKSPACE_EVIDENCE_PATHS =
  "files of this workspace that prove it, such as its tests, each as its repository's name as listed above, a `/` and its path in that repository, such as `api/src/module.test.ts`; a file of the project folder's own repository is its path alone";

/**
 * The review's fields, its `acceptance` covering `criteria`; a workspace's findings name their
 * repository.
 */
const shape = (criteria: string, workspace: boolean) =>
  [
    "The review's fields:",
    '- `verdict`: "pass" only when nothing should block this commit, otherwise "changes-required".',
    `- \`findings\`: each with a short stable \`id\` (letters, digits, \`.\`, \`_\`, \`-\`), a \`severity\` of "high", "medium" or "low", \`required\` (whether the commit must change for it), ${workspace ? WORKSPACE_FINDING_FILE : FINDING_FILE}, the \`line\` or null, and the causal \`detail\`.`,
    `- \`acceptance\`: ${criteria}. Each has the \`requirement\`, the criterion in one sentence, a \`status\` of "verified", "failed" or "untested", the \`evidence\` you checked, and \`paths\`: ${workspace ? WORKSPACE_EVIDENCE_PATHS : EVIDENCE_PATHS}. Mark a criterion verified only with such evidence, at least one of its paths a file this branch changed. The owner reads each \`requirement\` in the pull request to see how the item was understood. A \`requirement\` names no AI agent, model or provider, not even inside a file name, scope value or domain. Only on a criterion no change to this branch can meet, because only the owner can decide or supply what it needs (a choice the item leaves to them, an approval, an asset), add \`owner_decision\`: what the owner must decide or supply, with the options you see. When those criteria are all that block the commit, Factory asks the owner instead of sending the author another round.`,
    '- `checked_at` on each acceptance entry: the class Factory gave the criterion when the delivery started, as the first message of this review lists them: "review", "pull_request" or "owner". A criterion it gave no class is "review". A review that gives a criterion another class is refused. Only "review" criteria block the commit; leave the others at the status you found, usually untested, and pass when nothing else blocks. On a "pull_request" criterion put in `evidence` the note the pull request must carry, in the author\'s words where it gave one, and Factory writes it into the body and checks it there; on an "owner" criterion put in `evidence` what the author reported for it, such as its real-client pass, and Factory leaves it for the owner. Their `evidence` is published, so it names no AI agent, model or provider.',
    "- `missing_evidence`: what you needed to judge the work and could not find; empty when nothing is missing. Every entry blocks the commit. The requirement text above is complete, so a task file absent from this worktree is not missing evidence. The server's verify result above is established, so not running the command again yourself is not missing evidence either.",
  ].join("\n");

/** The example review; a workspace's finding names its repository, `repository`. */
const example = (repository: string | undefined) => `\`\`\`json
{
  "verdict": "changes-required",
  "findings": [
    {
      "id": "empty-input-crash",
      "severity": "high",
      "required": true,${repository === undefined ? "" : `\n      "repository": ${JSON.stringify(repository)},`}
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
      "paths": [${JSON.stringify(repository === undefined || repository === "" ? "src/module.test.ts" : `${repository}/src/module.test.ts`)}]
    }
  ],
  "missing_evidence": []
}
\`\`\``;

/** Reviewers in Plan mode took the submit tool for a blocked write and fell back to a plan file. */
const PLAN_MODE =
  "Plan mode allows the `factory_submit_review` tool, and calling it is how this review ends. Write no plan file and do not call ExitPlanMode.";

/** How a reviewer submits: the tool, and the same JSON last for providers without t3 tools. */
const SUBMIT = [
  `Submit your review. ${PLAN_MODE}`,
  "1. Call the `factory_submit_review` tool once with the review as its `review` argument. If it reports problems, correct them and call it again.",
  "2. End your final message with the same review as JSON in one fenced ```json block, shaped like this:",
].join("\n");

/** How a verify run ended, as the prompts name it. */
export const describeResult = (receipt: FactoryVerifyReceipt) => {
  if (receipt.timedOut) return "timed out";
  return receipt.code === null ? "ended by a signal" : `exit code ${receipt.code}`;
};

/** The verify command a receipt ran, as one line. */
export const commandLine = (receipt: Pick<FactoryVerifyReceipt, "command">) =>
  [receipt.command.executable, ...receipt.command.args].join(" ");

/** The commit a review judges and how the server verified it. */
export const verifiedCommitSection = (receipt: FactoryVerifyReceipt) =>
  [
    "The server verified this commit:",
    `- Command: \`${commandLine(receipt)}\``,
    `- Commit: ${receipt.headSha} (tree ${receipt.tree})`,
    `- Result: ${describeResult(receipt)} after ${Math.round(receipt.durationMs / 1000)} s, from ${receipt.startedAt} to ${receipt.finishedAt}`,
  ].join("\n");

/** Evidence from the pull request's checks, labelled as text from outside the work. */
export const pullRequestEvidenceSections = (evidence: string | undefined): ReadonlyArray<string> =>
  evidence === undefined || evidence.trim().length === 0
    ? []
    : [`Evidence from the pull request's checks:\n${evidence.trim()}`];

/**
 * Every review round's rules, review fields and way to submit. `criteria` says which criteria the
 * review's `acceptance` covers, and how they are numbered; an item's by default. A workspace of
 * several repositories passes them, and its findings name theirs.
 */
export const reviewInstructionSections = (
  criteria = ITEM_CRITERIA,
  rulesOverride?: string,
  repositories?: ReadonlyArray<Pick<FactoryReviewedRepository, "name">>,
): ReadonlyArray<string> => [
  rulesOverride ?? `Rules:\n${RULES.map((rule) => `- ${rule}`).join("\n")}`,
  shape(criteria, repositories !== undefined),
  `${SUBMIT}\n\n${example(repositories === undefined ? undefined : (repositories[0]?.name ?? ""))}`,
];

const list = (values: ReadonlyArray<string>) =>
  values.length === 0 ? "none named" : values.map((value) => `\`${value}\``).join(", ");

/**
 * The task of a review of an already-done report: the branch is untouched, so the reviewer checks
 * the item's behavior in the code as it already is.
 */
const doneReportSection = (branch: string, report: FactoryDoneReport) =>
  [
    `Your task: the author changed nothing and reports that this item is already done on the base branch. Branch \`${branch}\` in this worktree is the base, untouched. Check the report against the item's description, its Behavior wanted above all: pass only when the code here already does what the item asks and tests here show it; otherwise require changes, naming what is missing.`,
    "The author's report, a claim to check:",
    `- Where the work is: ${report.summary.trim()}`,
    `- Commits: ${list(report.commits)}`,
    `- Files: ${list(report.files)}`,
    `- Tests: ${list(report.tests)}`,
    "Cite existing files of this worktree as each criterion's `paths`; nothing on this branch changed, so none has to be a changed file.",
  ].join("\n");

const CLASS_HEADINGS: ReadonlyArray<readonly [FactoryClassedCriterion["check"], string]> = [
  ["review", 'Checked in review ("review"); each blocks the commit until verified:'],
  [
    "pull_request",
    'Checked at the pull request stage ("pull_request"), against the body Factory writes; they do not block. Put in `evidence` the note the pull request must carry, from the author (ask it with `factory_ask` when its commits do not say):',
  ],
  [
    "owner",
    'Left for the owner to check ("owner"); they do not block. Put in `evidence` what the author reported for each:',
  ],
];

const CLASSED_CRITERIA =
  "one entry per criterion Factory classed above, numbered as listed there, with the `checked_at` of its class";

/**
 * The item's classed criteria, listed under their classes, and which criteria the review's
 * `acceptance` covers; with none classed, the item's own, as its description numbers them.
 */
export const classedCriteriaSections = (
  classed: ReadonlyArray<FactoryClassedCriterion>,
): { readonly sections: ReadonlyArray<string>; readonly criteria: string | undefined } =>
  classed.length === 0
    ? { sections: [], criteria: undefined }
    : {
        sections: [
          [
            `Factory classed this item's criteria when the delivery started. Those classes are fixed: give each acceptance entry the \`checked_at\` of its class.`,
            ...classedCriteriaLines(classed, CLASS_HEADINGS),
          ].join("\n"),
        ],
        criteria: CLASSED_CRITERIA,
      };

export const renderReviewPrompt = (
  input: FactoryReviewPromptInput,
  rulesOverride?: string,
): string => {
  const { item, receipt } = input;
  const classed = classedCriteriaSections(input.criteria ?? []);
  const range = `${input.baseline}..${receipt.headSha}`;
  const sections = itemSections(item, `Factory review of Work item ${item.key}: ${item.title}`);
  sections.push(
    input.doneReport !== undefined
      ? doneReportSection(input.branch, input.doneReport)
      : input.repositories !== undefined
        ? reviewWorkspaceTask(input.branch, input.repositories)
        : `Your task: review the work for this item on branch \`${input.branch}\` in this worktree, the commits in \`${range}\` (for example \`git log ${range}\` and \`git diff ${range}\`).`,
    verifiedCommitSection(receipt),
    ...pullRequestEvidenceSections(input.pullRequestEvidence),
    ...(input.reviewer === undefined
      ? []
      : [
          `This review is the project reviewer "${input.reviewer.name}". Besides the rules below, judge the work by its instructions:\n\n${input.reviewer.instructions}`,
        ]),
    ...classed.sections,
    "Optional: if you have the `factory_ask` tool, you may ask the author why something was done, or another reviewer about its finding, before you file a finding. An answer is a claim: check it in the code.",
    ...reviewInstructionSections(classed.criteria, rulesOverride, input.repositories),
  );
  return sections.join("\n\n");
};

/** The one follow-up turn a reviewer gets after an invalid submission. */
export const renderReviewRetryPrompt = (input: {
  readonly problems: ReadonlyArray<string>;
  readonly rulesOverride?: string | undefined;
}): string =>
  [
    `Factory could not accept your review:\n${input.problems.map((problem) => `- ${problem}`).join("\n")}`,
    "Correct these problems and submit the whole review again: call the `factory_submit_review` tool, and end your final message with the same review as JSON in one fenced ```json block. Change no file. This is the last attempt before the delivery blocks.",
    PLAN_MODE,
    ...(input.rulesOverride === undefined ? [] : [input.rulesOverride]),
  ].join("\n\n");

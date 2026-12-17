import type { AssistantReviewSnapshot } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { mFallback, msg, type Msg } from "gt-i18n";
import type { M } from "gt-i18n";

/**
 * The surface's editable text. A list keeps its entries apart, since one entry can run over several
 * lines: anything flattening them to lines would turn it into several the owner never wrote.
 */
export interface ReviewDraft {
  readonly title: string;
  readonly goal: string;
  readonly acceptanceCriteria: ReadonlyArray<string>;
  readonly constraints: ReadonlyArray<string>;
  readonly decisions: ReadonlyArray<string>;
}

type ReviewEditable = Pick<
  AssistantReviewSnapshot,
  "title" | "goal" | "acceptanceCriteria" | "constraints" | "decisions"
>;

/** The entries as the server would store them. */
const tidied = (entries: ReadonlyArray<string>) =>
  entries.map((entry) => entry.trim()).filter((entry) => entry !== "");

const sameEntries = (left: ReadonlyArray<string>, right: ReadonlyArray<string>) => {
  const [first, second] = [tidied(left), tidied(right)];
  return first.length === second.length && first.every((entry, index) => entry === second[index]);
};

/** The draft of a snapshot. A title is the owner's to edit only once it is set on the brief. */
export const reviewDraftOf = (snapshot: ReviewEditable): ReviewDraft => ({
  title: snapshot.title.origin === "explicit" ? snapshot.title.text : "",
  goal: snapshot.goal,
  acceptanceCriteria: snapshot.acceptanceCriteria,
  constraints: snapshot.constraints,
  decisions: snapshot.decisions,
});

/** Only what the draft changed, so an edit can never restate a field someone else just saved. */
export function reviewPatchOf(draft: ReviewDraft, snapshot: ReviewEditable) {
  const base = reviewDraftOf(snapshot);
  const title = draft.title.trim();
  const goal = draft.goal.trim();
  return {
    ...(title === base.title.trim() ? {} : { title }),
    ...(goal === base.goal.trim() ? {} : { goal }),
    ...(sameEntries(draft.acceptanceCriteria, snapshot.acceptanceCriteria)
      ? {}
      : { acceptanceCriteria: tidied(draft.acceptanceCriteria) }),
    ...(sameEntries(draft.constraints, snapshot.constraints)
      ? {}
      : { constraints: tidied(draft.constraints) }),
    ...(sameEntries(draft.decisions, snapshot.decisions)
      ? {}
      : { decisions: tidied(draft.decisions) }),
  };
}

export const reviewDraftChanged = (draft: ReviewDraft, snapshot: ReviewEditable) =>
  Object.keys(reviewPatchOf(draft, snapshot)).length > 0;

/** A draft and the snapshot it was edited from, which a save names and compares with. */
export interface ReviewEditing {
  readonly base: ReviewEditable &
    Pick<AssistantReviewSnapshot, "projectId" | "ideaId" | "briefRevision">;
  readonly draft: ReviewDraft;
}

export const reviewEditingOf = (base: ReviewEditing["base"]): ReviewEditing => ({
  base,
  draft: reviewDraftOf(base),
});

export const reviewEdited = ({ draft, base }: ReviewEditing) => reviewDraftChanged(draft, base);

/**
 * What the owner is editing once a newer snapshot arrives. An untouched draft follows it. An edited
 * one stays on what it was edited from, never rebased onto a revision its owner has not seen: its
 * save then names that older revision, and is refused instead of undoing what changed since.
 */
export const reviewEditingAfter = (
  editing: ReviewEditing,
  next: ReviewEditing["base"],
): ReviewEditing => (reviewEdited(editing) ? editing : reviewEditingOf(next));

/** Whether what the owner is editing has been overtaken, so saving it would be refused. */
export const reviewEditOvertaken = (
  editing: ReviewEditing,
  snapshot: Pick<AssistantReviewSnapshot, "briefRevision">,
) => reviewEdited(editing) && editing.base.briefRevision !== snapshot.briefRevision;

/** The save of a draft: only what its owner changed, against the revision they changed it from. */
export const reviewSaveInput = ({ draft, base }: ReviewEditing) => ({
  projectId: base.projectId,
  ideaId: base.ideaId,
  expectedRevision: base.briefRevision,
  patch: reviewPatchOf(draft, base),
});

/**
 * Whether this surface may edit what it shows. Text it could not show whole stays with the assistant:
 * saving what was cut would lose the rest of it.
 */
export const reviewEditable = (context: {
  readonly permitted: boolean;
  readonly briefTruncated: boolean;
}) => context.permitted && !context.briefTruncated;

const NO_PERMISSION = msg(
  "This connection needs permission to write Work items and to run agents on this environment.",
);
const UNSAVED = msg("Save or discard your edits first: a start uses what is saved.");

/**
 * Whether the owner can start from this snapshot, and every reason not to. The server's reasons come
 * first; the permission and draft ones are this client's, and the server judges them again anyway.
 * `label` names the surface and `action` the button that starts, so the button never reads as one
 * more step of reviewing.
 */
export function reviewStartAvailability(
  snapshot: Pick<AssistantReviewSnapshot, "start">,
  context: { readonly permitted: boolean; readonly edited: boolean },
  resolve: M = mFallback,
) {
  // What stands in the way whatever the owner types, apart from their own unsaved draft.
  const blockers = [
    ...snapshot.start.blockers.map(({ message }) => message),
    ...(context.permitted ? [] : [resolve(NO_PERMISSION)]),
  ];
  const reasons = [...blockers, ...(context.edited ? [resolve(UNSAVED)] : [])];
  const amend = snapshot.start.mode === "amend";
  return {
    canStart: snapshot.start.mode !== "none" && reasons.length === 0,
    reasons,
    blockers,
    label: amend ? resolve(msg("Review and resume")) : resolve(msg("Review and start")),
    action: amend ? resolve(msg("Resume delivery")) : resolve(msg("Start delivery")),
  };
}

/** Says what a start would freeze, without implying anything is frozen yet. */
export const reviewFreezeNote = (
  mode: AssistantReviewSnapshot["start"]["mode"],
  resolve: M = mFallback,
) =>
  mode === "amend"
    ? resolve(
        msg(
          "These are the project's current settings. Resuming applies them to this delivery, which keeps counting what it has used.",
        ),
      )
    : resolve(
        msg(
          "These are the project's current settings, and they can still change. Only starting fixes them for this delivery; later edits apply to future deliveries.",
        ),
      );

const SCOPE_FIELD_LABELS: Record<string, string | Msg> = {
  title: msg({ context: "work item field" })`Title`,
  goal: msg({ context: "work item field" })`Goal`,
  acceptanceCriteria: msg("Acceptance criteria"),
  constraints: msg({ context: "work item field" })`Restrictions`,
  decisions: msg({ context: "work item field" })`Decisions`,
};

/** A changed scope field under the name its own section has here. */
export const reviewScopeFieldLabel = (field: string, resolve: M = mFallback) => {
  const label = SCOPE_FIELD_LABELS[field];
  return label === undefined ? field : resolve(label);
};

/**
 * What each way of delivering does, said beside the choice. A plan is only said to wait for its
 * owner when the pipeline a start would bind does not approve it by itself.
 */
export const reviewKindNote = (
  kind: AssistantReviewSnapshot["target"]["kind"],
  pipeline: AssistantReviewSnapshot["pipeline"],
  resolve: M = mFallback,
) =>
  kind === "single"
    ? resolve(msg("One delivery and one pull request."))
    : pipeline?.planApproval === "automatic"
      ? resolve(
          msg(
            "Factory plans child tasks first and starts them without waiting for you: this project approves plans automatically.",
          ),
        )
      : resolve(msg("Factory plans child tasks first, and waits for you to approve that plan."));

/** One labelled line of what the review shows. */
export interface ReviewFact {
  readonly key: string;
  readonly label: string;
  readonly value: string;
}

/** Where a start would capture and deliver. */
export const reviewDestinationFacts = (
  { repository, source, sourcesOmitted, item }: AssistantReviewSnapshot["target"],
  resolve: M = mFallback,
): ReadonlyArray<ReviewFact> => [
  ...(repository?.repositories === undefined
    ? [
        {
          key: "repository",
          label: resolve(msg("Repository")),
          value:
            repository === null
              ? resolve(msg("Could not be resolved"))
              : `${repository.repository ?? repository.workspaceRoot} (${repository.provider})`,
        },
      ]
    : // Each of several by its name, where a push goes and the pull request it would open.
      repository.repositories.map((each) => ({
        key: `repository:${each.name}`,
        label: resolve(msg("Repository")),
        value: `${each.name || repository.workspaceRoot}: ${[
          each.push.join(", "),
          ...(each.repository === null ? [] : [each.repository]),
        ].join(" → ")} (${each.provider})`,
      }))),
  ...(source === null
    ? []
    : [
        {
          key: "source",
          label: resolve(msg("Work source")),
          value: `${source.label} (${source.identity})`,
        },
      ]),
  ...(sourcesOmitted > 0
    ? [
        {
          key: "omitted",
          label: resolve(msg("More sources")),
          value: resolve(msg`${{ count: sourcesOmitted }} not listed here`),
        },
      ]
    : []),
  {
    key: "item",
    label: resolve(msg("Work item")),
    value: item === null ? resolve(msg("Created when you start")) : (item.key ?? item.itemId),
  },
];

const optionText = (
  option: AssistantReviewSnapshot["roles"]["author"]["options"][number],
  resolve: M,
) => {
  const text = `${option.id}: ${String(option.value)}`;
  return option.supported ? text : resolve(msg`${{ option: text }} (not supported)`);
};

/** A provider confirms what it runs only once it runs, which every role's request is read beside. */
export const REVIEW_PROVIDER_NOTE = msg(
  "These are requests. Provider confirmation: not reported until a role runs.",
);

/** One role's requested model and options. What the provider confirms is never implied by them. */
export function reviewRoleFact(
  name: string,
  role: AssistantReviewSnapshot["roles"]["author"],
  resolve: M = mFallback,
): ReviewFact {
  const options = [
    ...role.options.map((option) => optionText(option, resolve)),
    ...(role.optionsOmitted > 0
      ? [resolve(msg`… and ${{ count: role.optionsOmitted }} more`)]
      : []),
  ].join(", ");
  return {
    key: name,
    label: name,
    value: [
      role.offered ? role.model : resolve(msg`${{ model: role.model }} (not offered)`),
      ...(options === "" ? [] : [options]),
    ].join(" · "),
  };
}

const commandText = (command: AssistantReviewSnapshot["verifyCommand"], resolve: M) =>
  command === null
    ? resolve(msg({ context: "no command configured" })`None`)
    : [command.executable, ...command.args].join(" ");

/** Which reviews run and who approves a plan, once the server says what pipeline it would bind. */
const pipelineFacts = (
  pipeline: AssistantReviewSnapshot["pipeline"],
  resolve: M,
): ReadonlyArray<ReviewFact> => {
  if (pipeline === undefined) return [];
  const passes = [
    ...(pipeline.codeReview ? [resolve(msg("Code review"))] : []),
    ...pipeline.reviewers,
  ];
  const order =
    passes.join(resolve(msg({ context: "joins review passes in order" })`, then `)) ||
    resolve(msg({ context: "no review passes" })`None`);
  return [
    {
      key: "passes",
      label: resolve(msg({ context: "review passes of a delivery" })`Reviews`),
      value: pipeline.codeReview
        ? order
        : resolve(msg`${{ passes: order }}. The built-in code review is off.`),
    },
    ...(pipeline.reviewers.length === 0
      ? []
      : [
          {
            key: "pass-models",
            label: resolve(msg("Reviewer models")),
            value: resolve(
              msg(
                "Started from here, every reviewer runs on the Reviewer model shown above, not on a model of its own.",
              ),
            ),
          },
        ]),
    {
      key: "plan-approval",
      label: resolve(msg("Plan approval")),
      value:
        pipeline.planApproval === "automatic"
          ? resolve(msg("Automatic: planned tasks start without waiting for you"))
          : resolve(msg("You approve each plan")),
    },
    {
      key: "merge",
      label: resolve(msg("Pull request merge")),
      value:
        pipeline.merge === "automatic"
          ? resolve(msg("Automatic: Factory merges each pull request once its reviews pass"))
          : resolve(msg("You merge each pull request")),
    },
  ];
};

/** The limits and commands, each labelled for what it actually limits. */
export const reviewLimitFacts = (
  snapshot: Pick<
    AssistantReviewSnapshot,
    | "limits"
    | "verifyCommand"
    | "setupCommand"
    | "blockingSeverities"
    | "highRiskEffort"
    | "pipeline"
  >,
  resolve: M = mFallback,
): ReadonlyArray<ReviewFact> => {
  const upTo = (count: number) => resolve(msg`Up to ${{ count }}`);
  return [
    {
      key: "verify",
      label: resolve(msg("Verify command")),
      value: commandText(snapshot.verifyCommand, resolve),
    },
    {
      key: "setup",
      label: resolve(msg("Setup command")),
      value: commandText(snapshot.setupCommand, resolve),
    },
    ...pipelineFacts(snapshot.pipeline, resolve),
    { key: "fix", label: resolve(msg("Fix rounds")), value: upTo(snapshot.limits.maxFixRounds) },
    {
      key: "review",
      label: resolve(msg("Review rounds")),
      value: upTo(snapshot.limits.maxReviewRounds),
    },
    ...(snapshot.limits.maxFixCommitTurns === null
      ? []
      : [
          {
            key: "fix-commit",
            label: resolve(msg("Fix-commit turns")),
            value: upTo(snapshot.limits.maxFixCommitTurns),
          },
        ]),
    {
      key: "timeout",
      label: resolve(msg("Verify timeout")),
      value: resolve(msg`${{ count: snapshot.limits.verifyTimeoutMinutes }} minutes per command`),
    },
    // Nothing limits a delivery's total time, which reads worse left unsaid.
    { key: "total", label: resolve(msg("Total time")), value: resolve(msg("Not limited")) },
    {
      key: "severities",
      label: resolve(msg("Blocking severities")),
      value:
        snapshot.blockingSeverities.join(", ") ||
        resolve(msg({ context: "no severities block" })`None`),
    },
    { key: "effort", label: resolve(msg("High-risk effort")), value: snapshot.highRiskEffort },
  ];
};

/** The overrides that exist, or that none does, so the common case stays one line. */
export function reviewOverrideFact(
  overrides: AssistantReviewSnapshot["overrides"],
  resolve: M = mFallback,
): ReviewFact {
  const present = overrides.filter(({ state }) => state === "present").map(({ prompt }) => prompt);
  return {
    key: "overrides",
    label: resolve(msg("Prompt overrides")),
    value: overrides.some(({ state }) => state === "unknown")
      ? resolve(msg("Could not be read"))
      : present.length === 0
        ? resolve(msg({ context: "no prompt overrides" })`None`)
        : present.join(", "),
  };
}

/** The reason a request failed, in the words the server gave it. */
export function reviewFailureText(cause: Cause.Cause<unknown>, resolve: M = mFallback): string {
  const squashed = Cause.squash(cause);
  return squashed instanceof Error && squashed.message.trim() !== ""
    ? squashed.message
    : resolve(msg("The review could not be completed. Check the connection and try again."));
}

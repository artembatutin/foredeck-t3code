import type {
  ModelSelection,
  ProviderOptionDescriptor,
  ProviderOptionSelection,
  ProviderOptionSelectionValue,
} from "@t3tools/contracts";
import {
  FACTORY_PROPOSE_AFTER_DAYS_MAX,
  FACTORY_REVIEWERS_MAX,
  FACTORY_WORKSPACE_REPOSITORIES_MAX,
  type FactoryBranchSettings,
  type FactoryCleanupSettings,
  type FactoryCommand,
  type FactoryCommandProposal,
  type FactoryPipelineSettings,
  FactoryProjectSettings,
} from "@t3tools/contracts/fd/factory";
import { getProviderOptionCurrentLabel } from "@t3tools/shared/model";
import { mFallback, msg } from "gt-i18n";
import type { M } from "gt-i18n";
import * as Schema from "effect/Schema";

/** The bounds `FactoryProjectSettings` decodes with; the draft refuses anything outside them. */
export const FACTORY_SETTINGS_BOUNDS = {
  rounds: { minimum: 0, maximum: 10 },
  verifyTimeoutMinutes: { minimum: 1, maximum: 1440 },
  /** Empty for no limit. */
  maxActiveDeliveries: { minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
  executableLength: 1024,
  argLength: 8192,
  argCount: 256,
  highRiskEffortLength: 64,
  reviewerNameLength: 60,
  reviewerInstructionsLength: 4000,
  parentBranchPatternLength: 200,
  /** Empty for never. */
  proposeAfterDays: { minimum: 1, maximum: FACTORY_PROPOSE_AFTER_DAYS_MAX },
} as const;

/** A command as the form edits it: the executable and each argument on its own, never a shell line. */
export interface FactoryCommandDraft {
  readonly executable: string;
  readonly args: ReadonlyArray<string>;
}

export type FactoryRoleName = keyof FactoryProjectSettings["roles"];
/** The limits the form edits; the follow-through limit keeps its stored value, with no field. */
export type FactoryLimitName = Exclude<
  keyof FactoryProjectSettings["limits"],
  "maxFollowThroughRounds"
>;
export type FactoryCommandName = "verifyCommand" | "setupCommand" | "mainCheckCommand";

/** A custom reviewer as the form edits it; name and instructions hold the text their inputs hold. */
export interface FactoryReviewerDraft {
  readonly id: string;
  readonly name: string;
  readonly instructions: string;
  readonly model: ModelSelection | null;
}

export interface FactoryPipelineDraft {
  readonly start: FactoryPipelineSettings["start"];
  readonly codeReview: boolean;
  readonly planApproval: FactoryPipelineSettings["planApproval"];
  readonly reviewers: ReadonlyArray<FactoryReviewerDraft>;
  readonly merge: FactoryPipelineSettings["merge"];
}

/** Branch settings as the form edits them; the pattern holds the text its input holds. */
export type FactoryBranchesDraft = FactoryBranchSettings;

/** What an ended delivery leaves, as the form edits it; the days hold the text their input holds. */
export type FactoryCleanupDraft = Omit<FactoryCleanupSettings, "proposeAfterDays"> & {
  readonly proposeAfterDays: string;
};

/**
 * Project settings as the Factory form edits them. Limits hold the text their inputs hold.
 * `base` is the server value the draft keeps the fields it does not edit from (pipelineId).
 */
export interface FactorySettingsDraft {
  readonly base: FactoryProjectSettings;
  readonly verifyCommand: FactoryCommandDraft;
  readonly setupCommand: FactoryCommandDraft;
  readonly mainCheckCommand: FactoryCommandDraft;
  readonly roles: FactoryProjectSettings["roles"];
  readonly limits: Readonly<Record<FactoryLimitName, string>>;
  readonly blockingSeverities: FactoryProjectSettings["blockingSeverities"];
  readonly highRiskEffort: string;
  readonly pipeline: FactoryPipelineDraft;
  readonly intake: FactoryProjectSettings["intake"];
  readonly branches: FactoryBranchesDraft;
  readonly cleanup: FactoryCleanupDraft;
  /**
   * The order a delivery's pull requests merge in, by repository path, as saved and then edited.
   * A path the project no longer has stays until a save drops it.
   */
  readonly repositoryMergeOrder: ReadonlyArray<string>;
  /** The project's repository paths, once read; null keeps every saved path on save. */
  readonly projectRepositories: ReadonlyArray<string> | null;
  /** Options a model change took off a role because its new model does not offer them. */
  readonly droppedRoleOptions: Partial<
    Record<FactoryRoleName, ReadonlyArray<ProviderOptionSelection>>
  >;
}

export type FactorySettingsField =
  | `${FactoryCommandName}.executable`
  | `${FactoryCommandName}.args`
  | "highRiskEffort"
  | `limits.${FactoryLimitName}`
  | "pipeline.review"
  | "branches.parentBranchPattern"
  | "cleanup.proposeAfterDays"
  | `pipeline.reviewers.${string}.name`
  | `pipeline.reviewers.${string}.instructions`;

export type FactorySettingsErrors = Partial<Record<FactorySettingsField, string>>;

export type FactorySettingsDraftResult =
  | { readonly _tag: "Valid"; readonly settings: FactoryProjectSettings }
  | { readonly _tag: "Invalid"; readonly errors: FactorySettingsErrors };

const commandDraft = (command: FactoryCommand | null): FactoryCommandDraft =>
  command === null
    ? { executable: "", args: [] }
    : { executable: command.executable, args: [...command.args] };

const pipelineDraft = (pipeline: FactoryPipelineSettings): FactoryPipelineDraft => ({
  start: pipeline.start,
  codeReview: pipeline.codeReview,
  planApproval: pipeline.planApproval,
  merge: pipeline.merge,
  reviewers: pipeline.reviewers.map(({ id, name, instructions, model }) => ({
    id,
    name,
    instructions,
    model,
  })),
});

const cleanupDraft = (cleanup: FactoryCleanupSettings): FactoryCleanupDraft => ({
  ...cleanup,
  proposeAfterDays: cleanup.proposeAfterDays === null ? "" : String(cleanup.proposeAfterDays),
});

/** The draft of a server value, unedited. */
export const factorySettingsDraft = (
  settings: FactoryProjectSettings,
  projectRepositories: ReadonlyArray<string> | null = null,
): FactorySettingsDraft => ({
  base: settings,
  verifyCommand: commandDraft(settings.verifyCommand),
  setupCommand: commandDraft(settings.setupCommand),
  mainCheckCommand: commandDraft(settings.mainCheckCommand),
  roles: settings.roles,
  blockingSeverities: [...settings.blockingSeverities],
  highRiskEffort: settings.highRiskEffort,
  limits: {
    maxFixRounds: String(settings.limits.maxFixRounds),
    maxReviewRounds: String(settings.limits.maxReviewRounds),
    verifyTimeoutMinutes: String(settings.limits.verifyTimeoutMinutes),
    maxActiveDeliveries:
      settings.limits.maxActiveDeliveries === null
        ? ""
        : String(settings.limits.maxActiveDeliveries),
  },
  pipeline: pipelineDraft(settings.pipeline),
  intake: settings.intake,
  branches: { ...settings.branches },
  cleanup: cleanupDraft(settings.cleanup),
  repositoryMergeOrder: [...settings.repositoryMergeOrder],
  projectRepositories,
  droppedRoleOptions: {},
});

/**
 * The project's repositories in the order the draft merges their pull requests: those it names,
 * in that order, then the rest as the project lists them. Paths the project no longer has are
 * left out; without the project's repositories, the draft's order as it stands.
 */
export const factoryRepositoryMergeOrder = (draft: FactorySettingsDraft): ReadonlyArray<string> => {
  const project = draft.projectRepositories;
  if (project === null) return draft.repositoryMergeOrder;
  const named = draft.repositoryMergeOrder.filter((path) => project.includes(path));
  return [...new Set([...named, ...project])];
};

/** Moves a repository one place earlier (-1) or later (1) in the merge order; no-op at either end. */
export const moveFactoryRepository = (
  draft: FactorySettingsDraft,
  path: string,
  offset: -1 | 1,
): FactorySettingsDraft => {
  const order = [...factoryRepositoryMergeOrder(draft)];
  const from = order.indexOf(path);
  const to = from + offset;
  const moving = order[from];
  const other = order[to];
  if (from < 0 || moving === undefined || other === undefined) return draft;
  order[to] = moving;
  order[from] = other;
  // A saved path the project no longer has is kept until the owner saves.
  const gone = draft.repositoryMergeOrder.filter((entry) => !order.includes(entry));
  return { ...draft, repositoryMergeOrder: [...order, ...gone] };
};

/** The draft once the project's repositories are read; its order is left as it is until a save. */
export const withFactoryProjectRepositories = (
  draft: FactorySettingsDraft,
  projectRepositories: ReadonlyArray<string>,
): FactorySettingsDraft => ({ ...draft, projectRepositories });

/** The order a save stores: without paths the project no longer has, once it is known. */
const repositoryMergeOrderFromDraft = (draft: FactorySettingsDraft): ReadonlyArray<string> => {
  const project = draft.projectRepositories;
  const kept =
    project === null
      ? draft.repositoryMergeOrder
      : draft.repositoryMergeOrder.filter((path) => project.includes(path));
  return [...new Set(kept)].slice(0, FACTORY_WORKSPACE_REPOSITORIES_MAX);
};

/**
 * A command from its draft. A cleared executable removes the command, whatever arguments the form
 * still holds; one of only whitespace is refused as blank. Arguments are kept exactly as entered.
 */
const commandFromDraft = (
  name: FactoryCommandName,
  draft: FactoryCommandDraft,
  errors: FactorySettingsErrors,
): FactoryCommand | null => {
  if (draft.executable.length === 0) return null;
  const executable = draft.executable.trim();
  if (executable.length === 0) {
    errors[`${name}.executable`] =
      "Enter the executable, or clear the field to remove the command.";
    return null;
  }
  if (executable.length > FACTORY_SETTINGS_BOUNDS.executableLength) {
    errors[`${name}.executable`] =
      `Use at most ${FACTORY_SETTINGS_BOUNDS.executableLength} characters.`;
  }
  if (draft.args.length > FACTORY_SETTINGS_BOUNDS.argCount) {
    errors[`${name}.args`] = `Use at most ${FACTORY_SETTINGS_BOUNDS.argCount} arguments.`;
  } else if (draft.args.some((arg) => arg.length > FACTORY_SETTINGS_BOUNDS.argLength)) {
    errors[`${name}.args`] =
      `Keep each argument to at most ${FACTORY_SETTINGS_BOUNDS.argLength} characters.`;
  }
  return { executable, args: [...draft.args] };
};

const limitFromDraft = (
  name: FactoryLimitName,
  text: string,
  bounds: { readonly minimum: number; readonly maximum: number },
  errors: FactorySettingsErrors,
): number => {
  const value = /^\s*-?\d+\s*$/.test(text) ? Number(text) : Number.NaN;
  if (!Number.isSafeInteger(value) || value < bounds.minimum || value > bounds.maximum) {
    errors[`limits.${name}`] = `Enter a whole number from ${bounds.minimum} to ${bounds.maximum}.`;
  }
  return value;
};

/** A limit that an empty field turns off. */
const optionalLimitFromDraft = (
  name: FactoryLimitName,
  text: string,
  bounds: { readonly minimum: number; readonly maximum: number },
  errors: FactorySettingsErrors,
): number | null => {
  if (text.trim().length === 0) return null;
  const value = /^\s*-?\d+\s*$/.test(text) ? Number(text) : Number.NaN;
  if (!Number.isSafeInteger(value) || value < bounds.minimum || value > bounds.maximum) {
    errors[`limits.${name}`] =
      `Enter a whole number of at least ${bounds.minimum}, or leave it empty for no limit.`;
  }
  return value;
};

const reviewerText = (
  text: string,
  maximum: number,
  field: FactorySettingsField,
  blank: string,
  errors: FactorySettingsErrors,
) => {
  const trimmed = text.trim();
  if (trimmed.length === 0) errors[field] = blank;
  else if (trimmed.length > maximum) errors[field] = `Use at most ${maximum} characters.`;
  return trimmed;
};

const reviewerNameKey = (name: string) => name.trim().toLowerCase();

const pipelineFromDraft = (
  draft: FactoryPipelineDraft,
  errors: FactorySettingsErrors,
): FactoryPipelineSettings => {
  if (!draft.codeReview && draft.reviewers.length === 0) {
    errors["pipeline.review"] =
      "Turn on code review or add a reviewer. Every delivery needs a review.";
  }
  const reviewers = draft.reviewers.map((reviewer, index) => {
    const nameField = `pipeline.reviewers.${reviewer.id}.name` as const;
    const name = reviewerText(
      reviewer.name,
      FACTORY_SETTINGS_BOUNDS.reviewerNameLength,
      nameField,
      "Enter a name.",
      errors,
    );
    if (
      name.length > 0 &&
      draft.reviewers
        .slice(0, index)
        .some((earlier) => reviewerNameKey(earlier.name) === reviewerNameKey(name))
    ) {
      errors[nameField] = "Another reviewer has this name.";
    }
    const instructions = reviewerText(
      reviewer.instructions,
      FACTORY_SETTINGS_BOUNDS.reviewerInstructionsLength,
      `pipeline.reviewers.${reviewer.id}.instructions`,
      "Enter what this reviewer checks.",
      errors,
    );
    return { id: reviewer.id, name, instructions, model: reviewer.model };
  });
  return {
    start: draft.start,
    codeReview: draft.codeReview,
    planApproval: draft.planApproval,
    reviewers,
    merge: draft.merge,
  };
};

const branchesFromDraft = (
  draft: FactoryBranchesDraft,
  errors: FactorySettingsErrors,
): FactoryBranchSettings => {
  const parentBranchPattern = draft.parentBranchPattern.trim();
  if (parentBranchPattern.length === 0) {
    errors["branches.parentBranchPattern"] = "Enter a pattern with {key}.";
  } else if (parentBranchPattern.length > FACTORY_SETTINGS_BOUNDS.parentBranchPatternLength) {
    errors["branches.parentBranchPattern"] =
      `Use at most ${FACTORY_SETTINGS_BOUNDS.parentBranchPatternLength} characters.`;
  } else if (!parentBranchPattern.includes("{key}")) {
    errors["branches.parentBranchPattern"] =
      "Include {key}, so each parent gets a branch of its own.";
  }
  return { ...draft, parentBranchPattern };
};

const cleanupFromDraft = (
  draft: FactoryCleanupDraft,
  errors: FactorySettingsErrors,
): FactoryCleanupSettings => {
  const text = draft.proposeAfterDays.trim();
  const { minimum, maximum } = FACTORY_SETTINGS_BOUNDS.proposeAfterDays;
  const days = /^\d+$/.test(text) ? Number(text) : Number.NaN;
  if (text.length > 0 && !(days >= minimum && days <= maximum)) {
    errors["cleanup.proposeAfterDays"] =
      `Enter a whole number from ${minimum} to ${maximum}, or leave it empty for never.`;
  }
  return { ...draft, proposeAfterDays: text.length === 0 ? null : days };
};

/**
 * The settings a draft saves, or a message for each field it cannot save. The fields the draft
 * does not edit come from its base unchanged.
 */
export const factorySettingsFromDraft = (
  draft: FactorySettingsDraft,
): FactorySettingsDraftResult => {
  const errors: FactorySettingsErrors = {};
  const verifyCommand = commandFromDraft("verifyCommand", draft.verifyCommand, errors);
  const setupCommand = commandFromDraft("setupCommand", draft.setupCommand, errors);
  const mainCheckCommand = commandFromDraft("mainCheckCommand", draft.mainCheckCommand, errors);
  const highRiskEffort = draft.highRiskEffort.trim();
  if (highRiskEffort.length === 0) {
    errors.highRiskEffort = "Enter an effort value.";
  } else if (highRiskEffort.length > FACTORY_SETTINGS_BOUNDS.highRiskEffortLength) {
    errors.highRiskEffort = `Use at most ${FACTORY_SETTINGS_BOUNDS.highRiskEffortLength} characters.`;
  }
  const blockingSeverities = (["high", "medium", "low"] as const).filter((severity) =>
    draft.blockingSeverities.includes(severity),
  );
  const { rounds, verifyTimeoutMinutes, maxActiveDeliveries } = FACTORY_SETTINGS_BOUNDS;
  const limits = {
    maxFollowThroughRounds: draft.base.limits.maxFollowThroughRounds,
    maxFixRounds: limitFromDraft("maxFixRounds", draft.limits.maxFixRounds, rounds, errors),
    maxReviewRounds: limitFromDraft(
      "maxReviewRounds",
      draft.limits.maxReviewRounds,
      rounds,
      errors,
    ),
    verifyTimeoutMinutes: limitFromDraft(
      "verifyTimeoutMinutes",
      draft.limits.verifyTimeoutMinutes,
      verifyTimeoutMinutes,
      errors,
    ),
    maxActiveDeliveries: optionalLimitFromDraft(
      "maxActiveDeliveries",
      draft.limits.maxActiveDeliveries,
      maxActiveDeliveries,
      errors,
    ),
  };
  const pipeline = pipelineFromDraft(draft.pipeline, errors);
  const branches = branchesFromDraft(draft.branches, errors);
  const cleanup = cleanupFromDraft(draft.cleanup, errors);
  if (Object.keys(errors).length > 0) return { _tag: "Invalid", errors };
  return {
    _tag: "Valid",
    settings: {
      ...draft.base,
      verifyCommand,
      setupCommand,
      mainCheckCommand,
      roles: draft.roles,
      limits,
      blockingSeverities,
      highRiskEffort,
      pipeline,
      intake: draft.intake,
      branches,
      cleanup,
      repositoryMergeOrder: repositoryMergeOrderFromDraft(draft),
    },
  };
};

const FACTORY_ROLE_NAMES = ["planner", "author", "reviewer"] as const;

const sameCommand = (left: FactoryCommandDraft, right: FactoryCommandDraft) =>
  left.executable === right.executable &&
  left.args.length === right.args.length &&
  left.args.every((arg, index) => arg === right.args[index]);

const sameSelection = (left: ModelSelection | null, right: ModelSelection | null) =>
  left === right ||
  (left !== null &&
    right !== null &&
    left.instanceId === right.instanceId &&
    left.model === right.model &&
    JSON.stringify(left.options ?? null) === JSON.stringify(right.options ?? null));

const sameReviewers = (
  left: FactoryPipelineDraft["reviewers"],
  right: FactoryPipelineDraft["reviewers"],
) =>
  left.length === right.length &&
  left.every((reviewer, index) => {
    const other = right[index];
    return (
      other !== undefined &&
      reviewer.id === other.id &&
      reviewer.name === other.name &&
      reviewer.instructions === other.instructions &&
      sameSelection(reviewer.model, other.model)
    );
  });

const samePipeline = (left: FactoryPipelineDraft, right: FactoryPipelineDraft) =>
  left.start === right.start &&
  left.codeReview === right.codeReview &&
  left.planApproval === right.planApproval &&
  left.merge === right.merge &&
  sameReviewers(left.reviewers, right.reviewers);

const sameBranches = (left: FactoryBranchesDraft, right: FactoryBranchesDraft) =>
  left.topLevelStart === right.topLevelStart &&
  left.parentBranchPattern === right.parentBranchPattern &&
  left.parentPullRequestDraft === right.parentPullRequestDraft;

const FACTORY_CLEANUP_NAMES = [
  "deleteRemoteAfterMerge",
  "deleteLocalAfterMerge",
  "removeWorktree",
  "onCancel",
  "proposeAfterDays",
] as const;

const sameCleanup = (left: FactoryCleanupDraft, right: FactoryCleanupDraft) =>
  FACTORY_CLEANUP_NAMES.every((name) => left[name] === right[name]);

const sameOrder = (left: ReadonlyArray<string>, right: ReadonlyArray<string>) =>
  left.length === right.length && left.every((path, index) => path === right[index]);

const FACTORY_LIMIT_NAMES = [
  "maxFixRounds",
  "maxReviewRounds",
  "verifyTimeoutMinutes",
  "maxActiveDeliveries",
] as const;

const factoryRoleModelLabels = {
  planner: msg("Planner model"),
  author: msg("Author model"),
  reviewer: msg("Reviewer model"),
} as const;

const factoryLimitLabels = {
  maxFixRounds: msg("Fix rounds"),
  maxReviewRounds: msg("Review rounds"),
  verifyTimeoutMinutes: msg("Verify timeout"),
  maxActiveDeliveries: msg("Deliveries at once"),
} as const;

/** A setting the form edits, as a stable key; `factorySettingsDraftChangeKeys` lists them in form order. */
export type FactorySettingKey =
  | "verifyCommand"
  | "setupCommand"
  | "mainCheckCommand"
  | "plannerModel"
  | "authorModel"
  | "reviewerModel"
  | "start"
  | "intake"
  | "planApproval"
  | "codeReview"
  | "reviewers"
  | "merge"
  | FactoryLimitName
  | "blockingSeverities"
  | "highRiskEffort"
  | "topLevelStart"
  | "parentBranchPattern"
  | "parentPullRequestDraft"
  | (typeof FACTORY_CLEANUP_NAMES)[number]
  | "repositoryMergeOrder";

const factorySettingLabels = {
  verifyCommand: msg("Verify command"),
  setupCommand: msg("Setup command"),
  mainCheckCommand: msg("Main check"),
  plannerModel: factoryRoleModelLabels.planner,
  authorModel: factoryRoleModelLabels.author,
  reviewerModel: factoryRoleModelLabels.reviewer,
  start: msg({ context: "delivery stage that starts an item" })`Start`,
  intake: msg({ context: "who authorizes the rater's proposed work" })`Intake`,
  planApproval: msg("Approve plan"),
  codeReview: msg("Code review"),
  reviewers: msg("Reviewers"),
  merge: msg({ context: "delivery stage that merges the pull request" })`Merge`,
  ...factoryLimitLabels,
  blockingSeverities: msg("Blocking severities"),
  highRiskEffort: msg("High-risk effort"),
  topLevelStart: msg("Top-level items start from"),
  parentBranchPattern: msg("Parent branch pattern"),
  parentPullRequestDraft: msg("Parent pull request as draft"),
  deleteRemoteAfterMerge: msg("Delete the remote branch after merge"),
  deleteLocalAfterMerge: msg("Delete the local branch after merge"),
  removeWorktree: msg("Remove the worktree"),
  onCancel: msg("A cancelled delivery's branch"),
  proposeAfterDays: msg("Propose old branches for deletion"),
  repositoryMergeOrder: msg("Repository merge order"),
} satisfies Record<FactorySettingKey, Parameters<M>[0]>;

type FactorySettingChange = { readonly differs: boolean; readonly key: FactorySettingKey };

/** Every setting the form edits, in form order, with whether the draft differs from its base. */
const factorySettingsComparison = (
  draft: FactorySettingsDraft,
): ReadonlyArray<FactorySettingChange> => {
  const unedited = factorySettingsDraft(draft.base);
  const { pipeline } = draft;
  return [
    { differs: !sameCommand(draft.verifyCommand, unedited.verifyCommand), key: "verifyCommand" },
    { differs: !sameCommand(draft.setupCommand, unedited.setupCommand), key: "setupCommand" },
    {
      differs: !sameCommand(draft.mainCheckCommand, unedited.mainCheckCommand),
      key: "mainCheckCommand",
    },
    ...FACTORY_ROLE_NAMES.map((role) => ({
      differs: !sameSelection(draft.roles[role], unedited.roles[role]),
      key: `${role}Model` as const,
    })),
    { differs: pipeline.start !== unedited.pipeline.start, key: "start" },
    { differs: draft.intake !== unedited.intake, key: "intake" },
    { differs: pipeline.planApproval !== unedited.pipeline.planApproval, key: "planApproval" },
    { differs: pipeline.codeReview !== unedited.pipeline.codeReview, key: "codeReview" },
    {
      differs: !sameReviewers(pipeline.reviewers, unedited.pipeline.reviewers),
      key: "reviewers",
    },
    { differs: pipeline.merge !== unedited.pipeline.merge, key: "merge" },
    ...FACTORY_LIMIT_NAMES.map((limit) => ({
      differs: draft.limits[limit] !== unedited.limits[limit],
      key: limit,
    })),
    {
      differs: (["high", "medium", "low"] as const).some(
        (severity) =>
          draft.blockingSeverities.includes(severity) !==
          unedited.blockingSeverities.includes(severity),
      ),
      key: "blockingSeverities",
    },
    { differs: draft.highRiskEffort !== unedited.highRiskEffort, key: "highRiskEffort" },
    {
      differs: draft.branches.topLevelStart !== unedited.branches.topLevelStart,
      key: "topLevelStart",
    },
    {
      differs: draft.branches.parentBranchPattern !== unedited.branches.parentBranchPattern,
      key: "parentBranchPattern",
    },
    {
      differs: draft.branches.parentPullRequestDraft !== unedited.branches.parentPullRequestDraft,
      key: "parentPullRequestDraft",
    },
    ...FACTORY_CLEANUP_NAMES.map((name) => ({
      differs: draft.cleanup[name] !== unedited.cleanup[name],
      key: name,
    })),
    {
      differs: !sameOrder(draft.repositoryMergeOrder, unedited.repositoryMergeOrder),
      key: "repositoryMergeOrder",
    },
  ];
};

/** Whether saving the draft would change anything: it differs from its base in a field it edits. */
export const factorySettingsDraftChanged = (draft: FactorySettingsDraft): boolean => {
  const unedited = factorySettingsDraft(draft.base);
  return (
    !sameCommand(draft.verifyCommand, unedited.verifyCommand) ||
    !sameCommand(draft.setupCommand, unedited.setupCommand) ||
    !sameCommand(draft.mainCheckCommand, unedited.mainCheckCommand) ||
    draft.highRiskEffort !== unedited.highRiskEffort ||
    draft.intake !== unedited.intake ||
    (["high", "medium", "low"] as const).some(
      (severity) =>
        draft.blockingSeverities.includes(severity) !==
        unedited.blockingSeverities.includes(severity),
    ) ||
    FACTORY_ROLE_NAMES.some((role) => !sameSelection(draft.roles[role], unedited.roles[role])) ||
    FACTORY_LIMIT_NAMES.some((limit) => draft.limits[limit] !== unedited.limits[limit]) ||
    !samePipeline(draft.pipeline, unedited.pipeline) ||
    !sameBranches(draft.branches, unedited.branches) ||
    !sameCleanup(draft.cleanup, unedited.cleanup) ||
    !sameOrder(draft.repositoryMergeOrder, unedited.repositoryMergeOrder)
  );
};

/** The settings the draft holds edits to, in form order. */
export const factorySettingsDraftChangeKeys = (
  draft: FactorySettingsDraft,
): ReadonlyArray<FactorySettingKey> =>
  factorySettingsComparison(draft)
    .filter((setting) => setting.differs)
    .map((setting) => setting.key);

/** The names of the settings the draft holds edits to, in form order. */
export const factorySettingsDraftChanges = (
  draft: FactorySettingsDraft,
  resolve: M = mFallback,
): ReadonlyArray<string> =>
  factorySettingsDraftChangeKeys(draft).map((key) => resolve(factorySettingLabels[key]));

/** Whether the draft holds anything of the owner's to save or discard. */
export const factorySettingsDraftEdited = (draft: FactorySettingsDraft): boolean =>
  factorySettingsComparison(draft).some((setting) => setting.differs);

/** Settings a delivery fixes when it starts; it reads every other one again as it runs. */
const FACTORY_SETTINGS_FIXED_AT_START: ReadonlySet<FactorySettingKey> = new Set([
  "start",
  "planApproval",
  "codeReview",
  "reviewers",
  "merge",
  "maxFixRounds",
  "maxReviewRounds",
  // Read when a delivery starts and picks its branch; one already started keeps its base.
  "topLevelStart",
  "parentBranchPattern",
  "parentPullRequestDraft",
  // A delivery keeps the merge order it started with.
  "repositoryMergeOrder",
]);

/**
 * Which deliveries saved settings reach: only `new` ones when each is fixed at a delivery's start,
 * `running` ones too when none is, `mixed` when some are.
 */
export const factorySettingsSaveReach = (
  keys: ReadonlyArray<FactorySettingKey>,
): "new" | "running" | "mixed" => {
  const fixed = keys.filter((key) => FACTORY_SETTINGS_FIXED_AT_START.has(key)).length;
  if (fixed === keys.length) return "new";
  return fixed === 0 ? "running" : "mixed";
};

/**
 * A draft once the server's value moves, as when another client saves. An unedited draft shows
 * the new value; an edited one keeps every edit until it is saved or discarded, and takes the
 * new value for the fields the form does not edit and for any role or pipeline it left alone, so
 * a save never reverts what another client chose.
 */
export const rebaseFactorySettingsDraft = (
  draft: FactorySettingsDraft,
  next: FactoryProjectSettings,
): FactorySettingsDraft => {
  if (!factorySettingsDraftEdited(draft)) {
    return factorySettingsDraft(next, draft.projectRepositories);
  }
  const followed = (role: FactoryRoleName) =>
    sameSelection(draft.roles[role], draft.base.roles[role]) ? next.roles[role] : draft.roles[role];
  return {
    ...draft,
    base: next,
    pipeline: samePipeline(draft.pipeline, pipelineDraft(draft.base.pipeline))
      ? pipelineDraft(next.pipeline)
      : draft.pipeline,
    branches: sameBranches(draft.branches, draft.base.branches)
      ? { ...next.branches }
      : draft.branches,
    cleanup: sameCleanup(draft.cleanup, cleanupDraft(draft.base.cleanup))
      ? cleanupDraft(next.cleanup)
      : draft.cleanup,
    repositoryMergeOrder: sameOrder(draft.repositoryMergeOrder, draft.base.repositoryMergeOrder)
      ? [...next.repositoryMergeOrder]
      : draft.repositoryMergeOrder,
    roles: {
      planner: followed("planner"),
      author: followed("author"),
      reviewer: followed("reviewer"),
    },
  };
};

const withoutDropped = (draft: FactorySettingsDraft, role: FactoryRoleName) => {
  const { [role]: _restored, ...droppedRoleOptions } = draft.droppedRoleOptions;
  return droppedRoleOptions;
};

const sameModel = (left: ModelSelection | null, right: ModelSelection | null) =>
  left === right ||
  (left !== null &&
    right !== null &&
    left.instanceId === right.instanceId &&
    left.model === right.model);

/**
 * The owner picks a role's model, which applies to the draft at once. Its options the new model
 * offers (`descriptors`) go with it; the rest are dropped and listed in `droppedRoleOptions` until
 * the draft is saved or discarded. Picking the saved model again brings back its saved options.
 */
export const chooseFactoryRoleModel = (
  draft: FactorySettingsDraft,
  role: FactoryRoleName,
  next: ModelSelection | null,
  descriptors: ReadonlyArray<ProviderOptionDescriptor>,
): FactorySettingsDraft => {
  const current = draft.roles[role];
  if (sameModel(current, next)) return draft;
  const saved = draft.base.roles[role];
  if (sameModel(saved, next)) {
    return {
      ...draft,
      roles: { ...draft.roles, [role]: saved },
      droppedRoleOptions: withoutDropped(draft, role),
    };
  }
  const options = current?.options ?? [];
  const controls =
    next === null ? [] : factoryRoleOptionControls({ ...next, options }, descriptors);
  const offered = (option: ProviderOptionSelection) =>
    controls.some((control) => control.id === option.id && !control.unsupported);
  const kept = options.filter(offered);
  const dropped = options.filter((option) => !offered(option));
  const earlier = (draft.droppedRoleOptions[role] ?? []).filter(
    ({ id }) => !dropped.some((option) => option.id === id),
  );
  const listed = [...earlier, ...dropped];
  return {
    ...draft,
    roles: {
      ...draft.roles,
      [role]:
        next === null
          ? null
          : {
              instanceId: next.instanceId,
              model: next.model,
              ...(kept.length > 0 ? { options: kept } : {}),
            },
    },
    droppedRoleOptions:
      listed.length === 0
        ? withoutDropped(draft, role)
        : { ...draft.droppedRoleOptions, [role]: listed },
  };
};

/** One value a role option's control offers. */
export interface FactoryRoleOptionChoice {
  /** Stands for the value in the control: a value's JSON, or `FACTORY_OPTION_DEFAULT_VALUE`. */
  readonly value: string;
  readonly label: string;
  /** What choosing it saves; null removes the option, so the model's default applies. */
  readonly selection: ProviderOptionSelectionValue | null;
}

/** The control one option of a role gets. */
export interface FactoryRoleOptionControl {
  readonly id: string;
  readonly label: string;
  readonly description: string | undefined;
  /** The choice now in effect. */
  readonly value: string;
  readonly choices: ReadonlyArray<FactoryRoleOptionChoice>;
  /** A saved value the model does not offer, which stays saved until the owner changes it. */
  readonly unsupported: boolean;
}

/** The choice that removes a saved option. No value's JSON can read the same. */
export const FACTORY_OPTION_DEFAULT_VALUE = "default";

const choiceOf = (value: ProviderOptionSelectionValue, label: string): FactoryRoleOptionChoice => ({
  value: JSON.stringify(value),
  label,
  selection: value,
});

const onOff = (value: boolean, resolve: M) =>
  value
    ? resolve(msg({ context: "option value" })`On`)
    : resolve(msg({ context: "option value" })`Off`);

const notOffered = (value: ProviderOptionSelectionValue, resolve: M) =>
  resolve(
    msg`${{ value: typeof value === "string" ? value : onOff(value, resolve) }} (not offered)`,
  );

/**
 * A role's option controls, generated only from what its model describes: one per descriptor, and
 * none where it describes none. A saved option that no descriptor offers, or whose value it does not
 * offer, is listed all the same and flagged, the way the server judges it for a reviewed delivery,
 * so nothing saved is ever out of sight. The default model has no descriptors to read.
 */
export const factoryRoleOptionControls = (
  selection: ModelSelection | null,
  descriptors: ReadonlyArray<ProviderOptionDescriptor>,
  resolve: M = mFallback,
): ReadonlyArray<FactoryRoleOptionControl> => {
  if (selection === null) return [];
  const saved = selection.options ?? [];
  const described = descriptors.map((descriptor): FactoryRoleOptionControl => {
    const stored = saved.find(({ id }) => id === descriptor.id)?.value;
    const offered: ReadonlyArray<FactoryRoleOptionChoice> =
      descriptor.type === "select"
        ? descriptor.options.map((option) => choiceOf(option.id, option.label))
        : [choiceOf(true, onOff(true, resolve)), choiceOf(false, onOff(false, resolve))];
    const current = stored === undefined ? undefined : JSON.stringify(stored);
    const unsupported = current !== undefined && !offered.some(({ value }) => value === current);
    const fallback = getProviderOptionCurrentLabel(descriptor);
    return {
      id: descriptor.id,
      label: descriptor.label,
      description: descriptor.description,
      value: current ?? FACTORY_OPTION_DEFAULT_VALUE,
      choices: [
        {
          value: FACTORY_OPTION_DEFAULT_VALUE,
          label:
            fallback === undefined
              ? resolve(msg("Provider default"))
              : resolve(msg`Provider default (${{ fallback }})`),
          selection: null,
        },
        ...offered,
        ...(unsupported && stored !== undefined
          ? [choiceOf(stored, notOffered(stored, resolve))]
          : []),
      ],
      unsupported,
    };
  });
  const undescribed = saved
    .filter(({ id }) => !descriptors.some((descriptor) => descriptor.id === id))
    .map(({ id, value }): FactoryRoleOptionControl => ({
      id,
      label: id,
      description: undefined,
      value: JSON.stringify(value),
      choices: [
        {
          value: FACTORY_OPTION_DEFAULT_VALUE,
          label: resolve(msg("Remove this option")),
          selection: null,
        },
        choiceOf(value, notOffered(value, resolve)),
      ],
      unsupported: true,
    }));
  return [...described, ...undescribed];
};

/** Sets or, with null, removes one saved option of a role, leaving every other as it was. */
export const setFactoryRoleOption = (
  draft: FactorySettingsDraft,
  role: FactoryRoleName,
  id: string,
  value: ProviderOptionSelectionValue | null,
): FactorySettingsDraft => {
  const selection = draft.roles[role];
  if (selection === null) return draft;
  const saved = selection.options ?? [];
  const options =
    value === null
      ? saved.filter((option) => option.id !== id)
      : saved.some((option) => option.id === id)
        ? saved.map((option) => (option.id === id ? { id, value } : option))
        : [...saved, { id, value }];
  const { options: _replaced, ...rest } = selection;
  return {
    ...draft,
    roles: { ...draft.roles, [role]: options.length === 0 ? rest : { ...rest, options } },
  };
};

/** Fills a field from a proposal. A proposal is only ever a draft's value: nothing runs or saves. */
export const chooseFactoryCommandProposal = (
  draft: FactorySettingsDraft,
  name: FactoryCommandName,
  proposal: FactoryCommandProposal,
): FactorySettingsDraft => ({ ...draft, [name]: commandDraft(proposal.command) });

/** The command a validation would check, or null for a draft that holds none it could save. */
export const factoryCommandToCheck = (
  draft: FactoryCommandDraft,
  name: FactoryCommandName,
): FactoryCommand | null => {
  const errors: FactorySettingsErrors = {};
  const command = commandFromDraft(name, draft, errors);
  return Object.keys(errors).length > 0 ? null : command;
};

/** Why no reviewer can be added, or undefined when one can. */
export const factoryAddReviewerBlocked = (draft: FactorySettingsDraft): string | undefined =>
  draft.pipeline.reviewers.length >= FACTORY_REVIEWERS_MAX
    ? `A pipeline can have up to ${FACTORY_REVIEWERS_MAX} reviewers.`
    : undefined;

/** Adds an empty reviewer at the end, with an id no other reviewer in the list has. */
export const addFactoryReviewer = (draft: FactorySettingsDraft): FactorySettingsDraft => {
  if (factoryAddReviewerBlocked(draft) !== undefined) return draft;
  const taken = new Set(draft.pipeline.reviewers.map(({ id }) => id));
  let number = 1;
  while (taken.has(`reviewer-${number}`)) number += 1;
  const reviewer: FactoryReviewerDraft = {
    id: `reviewer-${number}`,
    name: "",
    instructions: "",
    model: null,
  };
  return {
    ...draft,
    pipeline: { ...draft.pipeline, reviewers: [...draft.pipeline.reviewers, reviewer] },
  };
};

const withReviewers = (
  draft: FactorySettingsDraft,
  reviewers: ReadonlyArray<FactoryReviewerDraft>,
): FactorySettingsDraft => ({ ...draft, pipeline: { ...draft.pipeline, reviewers } });

export const updateFactoryReviewer = (
  draft: FactorySettingsDraft,
  id: string,
  change: Partial<Omit<FactoryReviewerDraft, "id">>,
): FactorySettingsDraft =>
  withReviewers(
    draft,
    draft.pipeline.reviewers.map((reviewer) =>
      reviewer.id === id ? { ...reviewer, ...change } : reviewer,
    ),
  );

export const removeFactoryReviewer = (
  draft: FactorySettingsDraft,
  id: string,
): FactorySettingsDraft =>
  withReviewers(
    draft,
    draft.pipeline.reviewers.filter((reviewer) => reviewer.id !== id),
  );

/** Moves a reviewer one place earlier (-1) or later (1) in the run order; no-op at either end. */
export const moveFactoryReviewer = (
  draft: FactorySettingsDraft,
  id: string,
  offset: -1 | 1,
): FactorySettingsDraft => {
  const reviewers = [...draft.pipeline.reviewers];
  const from = reviewers.findIndex((reviewer) => reviewer.id === id);
  const to = from + offset;
  const moving = reviewers[from];
  const other = reviewers[to];
  if (from < 0 || moving === undefined || other === undefined) return draft;
  reviewers[to] = moving;
  reviewers[from] = other;
  return withReviewers(draft, reviewers);
};

const FACTORY_SETTINGS_DEFAULTS = Schema.decodeSync(FactoryProjectSettings)({});

/**
 * Whether any value Settings folds under Advanced (role options, the verify timeout, blocking
 * severities, high-risk effort) differs from what a project without saved settings has.
 */
export const factorySettingsDraftAdvanced = (draft: FactorySettingsDraft): boolean => {
  const defaults = FACTORY_SETTINGS_DEFAULTS;
  const severities = new Set(draft.blockingSeverities);
  return (
    Object.values(draft.roles).some((role) => (role?.options?.length ?? 0) > 0) ||
    draft.limits.verifyTimeoutMinutes.trim() !== String(defaults.limits.verifyTimeoutMinutes) ||
    severities.size !== defaults.blockingSeverities.length ||
    defaults.blockingSeverities.some((severity) => !severities.has(severity)) ||
    draft.highRiskEffort.trim() !== defaults.highRiskEffort
  );
};

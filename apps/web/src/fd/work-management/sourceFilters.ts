import {
  WORK_CODE_QUALITY_SEVERITIES,
  WORK_CODE_QUALITY_SOFTWARE_QUALITIES,
  type WorkSource,
  type WorkSourceConfig,
  type WorkSourceSaveInput,
} from "@t3tools/contracts/fd/work-management";

export const SENTRY_QUERY = "is:unresolved";

/** The filters of a Sentry or SonarQube source as their form fields hold them. */
export type SourceFiltersDraft =
  | {
      readonly kind: "sentry";
      readonly query: string;
      readonly environment: string;
      readonly stripPathPrefix: string;
    }
  | {
      readonly kind: "code-quality";
      readonly severities: string;
      readonly qualities: string;
      readonly ruleKeys: string;
      readonly pathFilter: string;
    };
export type SentryFiltersDraft = Extract<SourceFiltersDraft, { kind: "sentry" }>;
export type CodeQualityFiltersDraft = Extract<SourceFiltersDraft, { kind: "code-quality" }>;

export const NEW_SENTRY_FILTERS: SentryFiltersDraft = {
  kind: "sentry",
  query: SENTRY_QUERY,
  environment: "",
  stripPathPrefix: "",
};
export const NEW_CODE_QUALITY_FILTERS: CodeQualityFiltersDraft = {
  kind: "code-quality",
  severities: "BLOCKER, HIGH",
  qualities: "SECURITY",
  ruleKeys: "",
  pathFilter: "",
};

const listOf = (text: string) => [
  ...new Set(
    text
      .split(/[\s,]+/)
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0),
  ),
];

/** The entries of a comma-separated list that are among `known`, whatever their case. */
const knownOf = <const Known extends ReadonlyArray<string>>(
  known: Known,
  text: string,
): Array<Known[number]> => {
  const entered = new Set(listOf(text).map((entry) => entry.toUpperCase()));
  return known.filter((entry) => entered.has(entry));
};

/** The filters a stored source has, as its fields show them; null for a kind without these. */
export const sourceFiltersDraft = (
  source: Pick<WorkSource, "config">,
): SourceFiltersDraft | null => {
  const { config } = source;
  if (config.kind === "sentry") {
    return {
      kind: "sentry",
      query: config.query,
      environment: config.environment ?? "",
      stripPathPrefix: config.stripPathPrefix ?? "",
    };
  }
  if (config.kind === "code-quality") {
    return {
      kind: "code-quality",
      severities: config.severities.join(", "),
      qualities: config.softwareQualities.join(", "),
      ruleKeys: config.ruleKeys.join(", "),
      pathFilter: config.pathFilter ?? "",
    };
  }
  return null;
};

/** The config fields a draft stands for; a blank optional field is left out. */
export const sentryFiltersConfig = (draft: SentryFiltersDraft) => ({
  query: draft.query.trim(),
  ...(draft.environment.trim() ? { environment: draft.environment.trim() } : {}),
  ...(draft.stripPathPrefix.trim() ? { stripPathPrefix: draft.stripPathPrefix.trim() } : {}),
});
export const codeQualityFiltersConfig = (draft: CodeQualityFiltersDraft) => ({
  severities: knownOf(WORK_CODE_QUALITY_SEVERITIES, draft.severities),
  softwareQualities: knownOf(WORK_CODE_QUALITY_SOFTWARE_QUALITIES, draft.qualities),
  ruleKeys: listOf(draft.ruleKeys),
  ...(draft.pathFilter.trim() ? { pathFilter: draft.pathFilter.trim() } : {}),
});

const sameFilters = (left: SourceFiltersDraft, right: SourceFiltersDraft) =>
  JSON.stringify(left) === JSON.stringify(right);

/**
 * The save for the filters typed on a stored Sentry or SonarQube source. Null when the draft is
 * for another kind or stands for the filters the source already has.
 */
export const sourceFiltersSave = (
  source: Pick<WorkSource, "sourceId" | "projectId" | "label" | "config" | "version">,
  draft: SourceFiltersDraft,
): WorkSourceSaveInput | null => {
  let config: WorkSourceConfig;
  if (source.config.kind === "sentry" && draft.kind === "sentry") {
    const { environment: _environment, stripPathPrefix: _prefix, ...kept } = source.config;
    config = { ...kept, ...sentryFiltersConfig(draft) };
  } else if (source.config.kind === "code-quality" && draft.kind === "code-quality") {
    config = { kind: "code-quality", ...codeQualityFiltersConfig(draft) };
  } else {
    return null;
  }
  const current = sourceFiltersDraft(source);
  const next = sourceFiltersDraft({ config });
  if (current === null || next === null || sameFilters(current, next)) return null;
  return {
    sourceId: source.sourceId,
    projectId: source.projectId,
    label: source.label,
    config,
    expectedVersion: source.version,
  };
};

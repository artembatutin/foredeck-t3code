import { WORK_DEFAULT_MARKDOWN_SOURCE } from "@t3tools/client-runtime/fd/work-management";
import {
  type WorkSource,
  type WorkSourceConfig,
  type WorkSourceKind,
  workSourceClosesOnMerge,
} from "@t3tools/contracts/fd/work-management";

import { jiraLabelConfig, jiraLabelDraft } from "./jiraLabel";
import {
  NEW_CODE_QUALITY_FILTERS,
  NEW_SENTRY_FILTERS,
  codeQualityFiltersConfig,
  sentryFiltersConfig,
  sourceFiltersDraft,
  type CodeQualityFiltersDraft,
  type SentryFiltersDraft,
} from "./sourceFilters";

export const SENTRY_URL = "https://sentry.io";

/** The fields Add source sets, as a source's form holds them for every kind. */
export interface SourceFieldsDraft {
  readonly kind: WorkSourceKind;
  readonly directory: string;
  readonly autoStart: boolean;
  readonly closeOnMerge: boolean;
  readonly owner: string;
  readonly name: string;
  readonly host: string;
  readonly siteUrl: string;
  readonly projectKey: string;
  readonly email: string;
  readonly jiraLabel: string;
  readonly sentryUrl: string;
  readonly organization: string;
  readonly sentryProjects: string;
  readonly sentryFilters: SentryFiltersDraft;
  readonly codeQualityFilters: CodeQualityFiltersDraft;
}

/** What Add source starts with, the repository's owner and name filled in where known. */
export const newSourceFields = (
  kind: WorkSourceKind,
  repository?: { readonly owner?: string; readonly name?: string } | null,
): SourceFieldsDraft => ({
  kind,
  directory: WORK_DEFAULT_MARKDOWN_SOURCE.config.directory,
  autoStart: WORK_DEFAULT_MARKDOWN_SOURCE.config.autoStart,
  closeOnMerge: false,
  owner: repository?.owner ?? "",
  name: repository?.name ?? "",
  host: "github.com",
  siteUrl: "",
  projectKey: "",
  email: "",
  jiraLabel: "",
  sentryUrl: SENTRY_URL,
  organization: "",
  sentryProjects: "",
  sentryFilters: NEW_SENTRY_FILTERS,
  codeQualityFilters: NEW_CODE_QUALITY_FILTERS,
});

/** A stored source's fields as its card starts them. */
export const storedSourceFields = (source: Pick<WorkSource, "config">): SourceFieldsDraft => {
  const { config } = source;
  const fields = { ...newSourceFields(config.kind), closeOnMerge: workSourceClosesOnMerge(config) };
  const filters = sourceFiltersDraft(source);
  switch (config.kind) {
    case "markdown":
      return { ...fields, directory: config.directory, autoStart: config.autoStart };
    case "github":
      return { ...fields, owner: config.owner, name: config.name, host: config.host };
    case "jira":
      return {
        ...fields,
        siteUrl: config.siteUrl,
        projectKey: config.projectKey,
        email: config.email,
        jiraLabel: jiraLabelDraft(source),
      };
    case "sentry":
      return {
        ...fields,
        sentryUrl: config.baseUrl,
        organization: config.organization,
        sentryProjects: config.projects.join(", "),
        sentryFilters: filters?.kind === "sentry" ? filters : fields.sentryFilters,
      };
    case "code-quality":
      return {
        ...fields,
        codeQualityFilters: filters?.kind === "code-quality" ? filters : fields.codeQualityFilters,
      };
  }
};

const sentryProjectsOf = (typed: string) =>
  typed
    .split(/[\s,]+/)
    .map((slug) => slug.trim().toLowerCase())
    .filter((slug) => slug.length > 0);

/**
 * The config the fields stand for; null while a required field is blank. For a stored source it
 * keeps what the fields do not show, and says plainly what was cleared or turned off, since a
 * missing key keeps the server's stored value.
 */
export const sourceFieldsConfig = (
  fields: SourceFieldsDraft,
  closeOffered: boolean,
  stored?: WorkSourceConfig,
): WorkSourceConfig | null => {
  const closes = closeOffered
    ? stored === undefined
      ? fields.closeOnMerge
        ? { closeOnMerge: true }
        : {}
      : { closeOnMerge: fields.closeOnMerge }
    : {};
  const kept = stored?.kind === fields.kind ? stored : undefined;
  switch (fields.kind) {
    case "markdown": {
      const directory = fields.directory.trim().replace(/\/+$/, "");
      if (directory.length === 0) return null;
      const base = kept?.kind === "markdown" ? kept : {};
      return { ...base, kind: "markdown", directory, autoStart: fields.autoStart, ...closes };
    }
    case "github": {
      const [host, owner, name] = [fields.host.trim(), fields.owner.trim(), fields.name.trim()];
      if (!host || !owner || !name) return null;
      const base = kept?.kind === "github" ? kept : {};
      return { ...base, kind: "github", host, owner, name, ...closes };
    }
    case "jira": {
      const [siteUrl, projectKey, email] = [
        fields.siteUrl.trim(),
        fields.projectKey.trim().toUpperCase(),
        fields.email.trim(),
      ];
      if (!siteUrl || !projectKey || !email) return null;
      const base = kept?.kind === "jira" ? kept : {};
      return {
        ...base,
        kind: "jira",
        siteUrl,
        projectKey,
        email,
        // An empty label is how a stored source clears it.
        ...(kept === undefined
          ? jiraLabelConfig(fields.jiraLabel)
          : { label: fields.jiraLabel.trim() }),
        ...closes,
      };
    }
    case "sentry": {
      const projects = sentryProjectsOf(fields.sentryProjects);
      const [baseUrl, organization] = [
        fields.sentryUrl.trim(),
        fields.organization.trim().toLowerCase(),
      ];
      if (!baseUrl || !organization || projects.length === 0) return null;
      const base =
        kept?.kind === "sentry"
          ? (({ environment: _environment, stripPathPrefix: _prefix, ...rest }) => rest)(kept)
          : {};
      return {
        ...base,
        kind: "sentry",
        baseUrl,
        organization,
        projects,
        ...sentryFiltersConfig(fields.sentryFilters),
        ...closes,
      };
    }
    case "code-quality":
      return { kind: "code-quality", ...codeQualityFiltersConfig(fields.codeQualityFilters) };
  }
};

/** A new source's label, named after what it tracks. */
export const newSourceLabel = (config: WorkSourceConfig, sonarQubeLabel: string): string => {
  switch (config.kind) {
    case "markdown":
      return WORK_DEFAULT_MARKDOWN_SOURCE.label;
    case "github":
      return `${config.owner}/${config.name}`;
    case "jira":
      return config.projectKey;
    case "code-quality":
      return sonarQubeLabel;
    case "sentry":
      return `${config.organization}/${config.projects.join(", ")}`;
  }
};

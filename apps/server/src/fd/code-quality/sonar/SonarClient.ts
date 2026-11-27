import * as Effect from "effect/Effect";

import type { SonarApi, SonarServer } from "./SonarApi.ts";
import {
  decodeBranches,
  decodeComponentTree,
  decodeIssues,
  decodeProjectStatus,
  decodePullRequests,
  decodeRule,
  decodeSourceLines,
  decodeValid,
  type IssueJson,
} from "./sonarJson.ts";

/**
 * The Web API calls this feature makes, each checked against the SonarQube Server source and
 * SonarQube Cloud's `api/webservices/list`. Where the two differ the request follows `cloud`.
 */

export interface SonarTarget {
  readonly server: SonarServer;
  readonly token: string;
  readonly organization: string | null;
  readonly projectKey: string;
}

/** What an analysis covers: a pull request, or a branch where the edition analyses no pull requests. */
export type AnalysisScope =
  | { readonly type: "pullRequest"; readonly number: number }
  | { readonly type: "branch"; readonly name: string };

/** No scope is the main branch, which SonarQube answers for when a request names none. */
const scopeParams = (scope: AnalysisScope | null) =>
  scope === null
    ? {}
    : scope.type === "pullRequest"
      ? { pullRequest: String(scope.number) }
      : { branch: scope.name };

/** What narrows an issue search beyond its scope and statuses. An empty list narrows nothing. */
export interface IssueFilter {
  readonly impactSeverities?: ReadonlyArray<string>;
  readonly impactSoftwareQualities?: ReadonlyArray<string>;
  readonly rules?: ReadonlyArray<string>;
  /** One file, by its path from the analysis base directory. */
  readonly file?: string;
  readonly assignedToMe?: boolean;
  readonly comments?: boolean;
}

const listParam = (values: ReadonlyArray<string> | undefined) =>
  values === undefined || values.length === 0 ? undefined : values.join(",");

const PAGE_SIZE = 500;
/** SonarQube answers 400 past its first 10,000 results. */
const MAX_PAGES = 10_000 / PAGE_SIZE;
/** Statuses an annotation shows: unresolved ones, and the two a triage can undo. */
export const SHOWN_ISSUE_STATUSES = "OPEN,CONFIRMED,ACCEPTED,FALSE_POSITIVE";

export interface SonarIssuePage {
  readonly issues: ReadonlyArray<IssueJson>;
  readonly total: number;
  /** Component key to the file's path from the analysis base directory. */
  readonly paths: ReadonlyMap<string, string>;
  readonly ruleNames: ReadonlyMap<string, string>;
}

export interface SonarFileCoverage {
  readonly componentKey: string;
  readonly path: string;
}

export interface SonarLineCoverage {
  readonly line: number;
  readonly state: "uncovered" | "partial";
}

/** An analysis by when it ran and what it ran on; SonarQube exposes no id for one. */
const analysisIdOf = (analysed: {
  readonly analysisDate?: string | undefined;
  readonly commit?: { readonly sha?: string | undefined } | undefined;
}): string | null =>
  analysed.analysisDate === undefined && analysed.commit?.sha === undefined
    ? null
    : `${analysed.analysisDate ?? ""}@${analysed.commit?.sha ?? ""}`;

const numberOf = (value: string | number | undefined): number => {
  const parsed = typeof value === "number" ? value : Number(value ?? Number.NaN);
  return Number.isFinite(parsed) ? parsed : 0;
};

export const make = (api: SonarApi) => {
  const read = (
    target: SonarTarget,
    endpoint: string,
    params: Record<string, string | undefined>,
  ) =>
    api.request(target.server, target.token, {
      operation: endpoint,
      kind: "read",
      endpoint,
      params,
    });
  const write = (target: SonarTarget, endpoint: string, params: Record<string, string>) =>
    api.request(target.server, target.token, {
      operation: endpoint,
      kind: "write",
      endpoint,
      params,
    });

  /**
   * The pull request's latest analysis, `null` when it has none yet. `supported: false` when the
   * server has no pull request analysis at all, which it says by not knowing the endpoint.
   */
  const pullRequestAnalysis = Effect.fn("SonarClient.pullRequestAnalysis")(function* (
    target: SonarTarget,
    number: number,
  ) {
    const listed = yield* read(target, "project_pull_requests/list", {
      project: target.projectKey,
    }).pipe(
      Effect.flatMap(decodePullRequests),
      Effect.map((answer) => ({ supported: true as const, answer })),
      Effect.catchTags({
        CodeQualityNotFound: (error) =>
          /unknown url/iu.test(error.detail)
            ? Effect.succeed({ supported: false as const })
            : Effect.fail(error),
      }),
    );
    if (!listed.supported) return { supported: false as const };
    const found = listed.answer.pullRequests.find((entry) => entry.key === String(number));
    return {
      supported: true as const,
      analysisId: found === undefined ? null : analysisIdOf(found),
    };
  });

  /** The branch's latest analysis, `null` when SonarQube has not analysed that branch. */
  const branchAnalysis = Effect.fn("SonarClient.branchAnalysis")(function* (
    target: SonarTarget,
    name: string,
  ) {
    const answer = yield* read(target, "project_branches/list", {
      project: target.projectKey,
    }).pipe(Effect.flatMap(decodeBranches));
    const found = answer.branches.find((branch) => branch.name === name);
    return found === undefined ? null : analysisIdOf(found);
  });

  /** `NONE` when SonarQube knows the project but has computed no gate for the scope. */
  const gate = Effect.fn("SonarClient.gate")(function* (target: SonarTarget, scope: AnalysisScope) {
    return yield* read(target, "qualitygates/project_status", {
      projectKey: target.projectKey,
      ...scopeParams(scope),
    }).pipe(
      Effect.flatMap(decodeProjectStatus),
      Effect.map(({ projectStatus }) => ({
        status: projectStatus.status,
        conditions: projectStatus.conditions ?? [],
      })),
      Effect.catchTags({
        CodeQualityNotFound: () => Effect.succeed({ status: "NONE", conditions: [] }),
      }),
    );
  });

  const issuePage = (
    target: SonarTarget,
    scope: AnalysisScope | null,
    options: {
      readonly statuses: string;
      readonly page: number;
      readonly size: number;
      readonly filter?: IssueFilter | undefined;
    },
  ) =>
    read(target, "issues/search", {
      // Server renamed `componentKeys` to `components` in 10.2; Cloud rejects the new name.
      // A file's key is its project's key and its path.
      [target.server.cloud ? "componentKeys" : "components"]:
        options.filter?.file === undefined
          ? target.projectKey
          : `${target.projectKey}:${options.filter.file}`,
      ...(target.server.cloud && target.organization !== null
        ? { organization: target.organization }
        : {}),
      ...scopeParams(scope),
      issueStatuses: options.statuses,
      impactSeverities: listParam(options.filter?.impactSeverities),
      impactSoftwareQualities: listParam(options.filter?.impactSoftwareQualities),
      rules: listParam(options.filter?.rules),
      ...(options.filter?.assignedToMe === true ? { assignees: "__me__" } : {}),
      additionalFields: `rules,transitions${options.filter?.comments === true ? ",comments" : ""}`,
      p: String(options.page),
      ps: String(options.size),
    }).pipe(Effect.flatMap(decodeIssues));

  /** Issues of the scope, every page up to `limit`. `total` counts what SonarQube has. */
  const issues = Effect.fn("SonarClient.issues")(function* (
    target: SonarTarget,
    scope: AnalysisScope | null,
    options: {
      readonly statuses: string;
      readonly limit?: number;
      readonly filter?: IssueFilter | undefined;
    },
  ) {
    const limit = options.limit ?? PAGE_SIZE * MAX_PAGES;
    const size = Math.min(PAGE_SIZE, limit);
    const collected: Array<IssueJson> = [];
    const paths = new Map<string, string>();
    const ruleNames = new Map<string, string>();
    let total = 0;
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const answer = yield* issuePage(target, scope, {
        statuses: options.statuses,
        page,
        size,
        filter: options.filter,
      });
      total = answer.paging?.total ?? answer.total ?? collected.length + answer.issues.length;
      collected.push(...answer.issues);
      for (const component of answer.components ?? []) {
        if (component.path !== undefined) paths.set(component.key, component.path);
      }
      for (const rule of answer.rules ?? []) {
        if (rule.name !== undefined) ruleNames.set(rule.key, rule.name);
      }
      if (answer.issues.length < size || collected.length >= Math.min(total, limit)) break;
    }
    return {
      issues: collected.slice(0, limit),
      total,
      paths,
      ruleNames,
    } satisfies SonarIssuePage;
  });

  /** Files of the scope with new lines or branches no test reaches, by path. */
  const uncoveredFiles = Effect.fn("SonarClient.uncoveredFiles")(function* (
    target: SonarTarget,
    scope: AnalysisScope,
  ) {
    const files = new Map<string, SonarFileCoverage>();
    let seen = 0;
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const answer = yield* read(target, "measures/component_tree", {
        component: target.projectKey,
        ...scopeParams(scope),
        metricKeys: "new_uncovered_lines,new_uncovered_conditions",
        qualifiers: "FIL",
        strategy: "leaves",
        p: String(page),
        ps: String(PAGE_SIZE),
      }).pipe(Effect.flatMap(decodeComponentTree));
      for (const component of answer.components) {
        const uncovered = (component.measures ?? []).some(
          // Server answers `period`, Cloud `periods`; older servers a bare `value`.
          (measure) =>
            numberOf(measure.period?.value ?? measure.periods?.[0]?.value ?? measure.value) > 0,
        );
        if (uncovered && component.path !== undefined) {
          files.set(component.path, { componentKey: component.key, path: component.path });
        }
      }
      seen += answer.components.length;
      if (answer.components.length < PAGE_SIZE || seen >= (answer.paging?.total ?? 0)) break;
    }
    return files as ReadonlyMap<string, SonarFileCoverage>;
  });

  /** New lines of one file that tests miss, wholly or in some branch. */
  const lineCoverage = Effect.fn("SonarClient.lineCoverage")(function* (
    target: SonarTarget,
    scope: AnalysisScope,
    componentKey: string,
  ) {
    const answer = yield* read(target, "sources/lines", {
      key: componentKey,
      ...scopeParams(scope),
    }).pipe(Effect.flatMap(decodeSourceLines));
    return answer.sources.flatMap((source): Array<SonarLineCoverage> => {
      if (source.isNew !== true || source.lineHits === undefined) return [];
      if (source.lineHits === 0) return [{ line: source.line, state: "uncovered" }];
      return (source.conditions ?? 0) > (source.coveredConditions ?? 0)
        ? [{ line: source.line, state: "partial" }]
        : [];
    });
  });

  const rule = Effect.fn("SonarClient.rule")(function* (target: SonarTarget, key: string) {
    const answer = yield* read(target, "rules/show", {
      key,
      // Cloud refuses the call without the organization; Server has no such parameter.
      ...(target.server.cloud && target.organization !== null
        ? { organization: target.organization }
        : {}),
    }).pipe(Effect.flatMap(decodeRule));
    return answer.rule;
  });

  const addComment = (target: SonarTarget, issue: string, text: string) =>
    write(target, "issues/add_comment", { issue, text }).pipe(Effect.asVoid);

  const transition = (
    target: SonarTarget,
    issue: string,
    to: "accept" | "falsepositive" | "reopen",
  ) => write(target, "issues/do_transition", { issue, transition: to }).pipe(Effect.asVoid);

  /** Whether the server takes the token. It answers `valid: true` to no token at all. */
  const tokenValid = (target: SonarTarget) =>
    read(target, "authentication/validate", {}).pipe(
      Effect.flatMap(decodeValid),
      Effect.map((answer) => answer.valid),
    );

  /** Succeeds when the token may browse the project. */
  const project = (target: SonarTarget) =>
    read(target, "components/show", { component: target.projectKey }).pipe(Effect.asVoid);

  /**
   * Whether the token may accept and dismiss issues. SonarQube only says through the
   * transitions it offers on an issue, so a project with no open issue cannot tell: `null`.
   */
  const canAdministerIssues = Effect.fn("SonarClient.canAdministerIssues")(function* (
    target: SonarTarget,
  ) {
    const answer = yield* read(target, "issues/search", {
      [target.server.cloud ? "componentKeys" : "components"]: target.projectKey,
      issueStatuses: "OPEN",
      additionalFields: "transitions",
      ps: "1",
    }).pipe(Effect.flatMap(decodeIssues));
    const first = answer.issues[0];
    if (first === undefined) return null;
    return (first.transitions ?? []).some((name) => name === "accept" || name === "falsepositive");
  });

  return {
    pullRequestAnalysis,
    branchAnalysis,
    gate,
    issues,
    uncoveredFiles,
    lineCoverage,
    rule,
    addComment,
    transition,
    tokenValid,
    project,
    canAdministerIssues,
  };
};

export type SonarClient = ReturnType<typeof make>;

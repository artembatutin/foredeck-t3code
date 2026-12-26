import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { WorkItemSummary, WorkListQuery } from "@t3tools/contracts/fd/work-management";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import {
  type CodeQualityBacklog,
  type CodeQualityBacklogIssue,
  type CodeQualityDomainError,
  CodeQualityService,
} from "../../../code-quality/index.ts";
import { isAgentActor } from "../../authority.ts";
import {
  type WorkDomainError,
  WorkForbidden,
  WorkInvalid,
  WorkItemNotFound,
  WorkRateLimited,
  WorkStale,
  WorkUnauthenticated,
  WorkUnavailable,
  WorkUnsupported,
} from "../../errors.ts";
import {
  CODE_QUALITY_WRITABLE_STATUSES,
  type CodeQualityIssueState,
  codeQualityStatesFor,
  toCodeQualityWrite,
  workStatusWorkflow,
} from "../../model/status.ts";
import type { WorkSourceAdapter, WorkSourceRuntime } from "../WorkSourceAdapter.ts";
import {
  backlogIdentity,
  type CodeQualityConfig,
  groupIssues,
  toComment,
  toDetail,
  toSummary,
} from "./grouping.ts";

/** An unfiltered list leaves out fixed issues: SonarQube keeps them only until it purges them. */
const LISTED_STATES: ReadonlyArray<CodeQualityIssueState> = ["open", "accepted", "false_positive"];
const EVERY_STATE: ReadonlyArray<CodeQualityIssueState> = [...LISTED_STATES, "fixed"];
const SNAPSHOT_CONCURRENCY = 4;

const configOf = (runtime: Pick<WorkSourceRuntime, "config">): CodeQualityConfig => {
  if (runtime.config.kind !== "code-quality") {
    throw new Error("A SonarQube backlog needs a code quality config.");
  }
  return runtime.config;
};

/** A code quality failure as Work reports one; the connection is fixed in project settings. */
const toWorkError = (error: CodeQualityDomainError): WorkDomainError => {
  switch (error._tag) {
    case "CodeQualityNotConfigured":
      return new WorkUnavailable({
        detail: "Connect the project to SonarQube in its settings before adding its backlog.",
      });
    case "CodeQualityUnauthenticated":
      return new WorkUnauthenticated({ detail: error.message });
    case "CodeQualityForbidden":
    case "CodeQualityPermissionDenied":
      return new WorkForbidden({ detail: error.message });
    case "CodeQualityRateLimited":
      return new WorkRateLimited({});
    case "CodeQualityInvalid":
      return new WorkInvalid({ detail: error.message });
    case "CodeQualityNotFound":
    case "CodeQualityUnavailable":
      return new WorkUnavailable({ detail: error.message });
  }
};

const asWork = <A>(effect: Effect.Effect<A, CodeQualityDomainError>) =>
  Effect.mapError(effect, toWorkError);

/**
 * The main branch's SonarQube issues as a backlog, one item per rule and file, through the
 * project's code quality connection. The token never reaches Work: `backlog` holds it.
 */
export const makeAdapter = (backlog: CodeQualityBacklog): WorkSourceAdapter => {
  /** The rule and file an item id stands for, and every issue SonarQube has for them. */
  const readGroup = Effect.fn("CodeQualitySource.readGroup")(function* (
    projectId: ProjectId,
    itemId: string,
    options: { readonly comments?: boolean } = {},
  ) {
    const known = Option.getOrUndefined(yield* asWork(backlog.group(projectId, itemId)));
    if (known === undefined) return yield* new WorkItemNotFound({ itemId });
    const page = yield* backlog
      .issues(projectId, {
        statuses: EVERY_STATE,
        ruleKeys: [known.ruleKey],
        file: known.path,
        ...(options.comments === true ? { comments: true } : {}),
      })
      .pipe(
        // SonarQube forgets a file that is gone; while the project still reads, that is no issue.
        Effect.catchTags({
          CodeQualityNotFound: () =>
            backlog
              .check(projectId)
              .pipe(Effect.map((browse) => ({ issues: [], truncated: false, browse }))),
        }),
        asWork,
      );
    const issues = page.issues.filter(
      (issue) => issue.ruleKey === known.ruleKey && issue.path === known.path,
    );
    return {
      group: {
        ruleKey: known.ruleKey,
        ruleName: issues[0]?.ruleName ?? known.ruleKey,
        path: known.path,
        issues,
      },
      browse: page.browse,
    };
  });

  const summary = (runtime: WorkSourceRuntime, itemId: string) =>
    readGroup(runtime.projectId, itemId).pipe(
      Effect.map(({ group, browse }) => toSummary(runtime.sourceId, group, browse)),
    );

  const matches = (item: WorkItemSummary, query: WorkListQuery) => {
    const statuses = query.statuses ?? [];
    const search = (query.search ?? "").trim().toLowerCase();
    return (
      (statuses.length === 0 || statuses.some((status) => status === item.status)) &&
      (query.labels ?? []).every((label) => item.labels.includes(label.toLowerCase())) &&
      (search.length === 0 || `${item.key} ${item.title}`.toLowerCase().includes(search))
    );
  };

  return {
    kind: "code-quality",
    postsThreadResults: false,
    capabilities: {
      create: false,
      statuses: CODE_QUALITY_WRITABLE_STATUSES,
      fields: [],
      comments: "add",
      transitions: false,
      people: false,
      closeOnMerge: false,
    },
    identity: (config) => (config.kind === "code-quality" ? backlogIdentity(config) : ""),
    test: Effect.fn("CodeQualitySource.test")(function* ({ projectId, config }) {
      if (config.kind !== "code-quality") {
        return yield* new WorkInvalid({ detail: "Not a SonarQube backlog." });
      }
      const browse = yield* asWork(backlog.check(projectId));
      return {
        identity: backlogIdentity(config),
        message: `Reads ${browse.projectKey} on ${browse.host}.`,
      };
    }),
    workflow: () => Effect.succeed(workStatusWorkflow(["todo", "done", "cancelled"])),
    prepare: () => Effect.void,
    list: Effect.fn("CodeQualitySource.list")(function* (runtime, query) {
      const config = configOf(runtime);
      const requested = query.statuses ?? [];
      const states = requested.length === 0 ? LISTED_STATES : codeQualityStatesFor(requested);
      if (states.length === 0) return { items: [], nextCursor: null, stale: false };
      const page = yield* asWork(
        backlog.issues(runtime.projectId, {
          statuses: states,
          severities: config.severities,
          softwareQualities: config.softwareQualities,
          ruleKeys: config.ruleKeys,
          ...(query.assignee === "me" ? { assignedToMe: true } : {}),
        }),
      );
      const groups = groupIssues(page.issues, config.pathFilter);
      const items = groups
        .map((group) => ({ group, item: toSummary(runtime.sourceId, group, page.browse) }))
        .filter(({ item }) => matches(item, query));
      const offset = Math.max(0, Number.parseInt(query.cursor ?? "0", 10) || 0);
      const shown = items.slice(offset, offset + query.limit);
      // An item is found again by its id only through this record.
      yield* asWork(
        backlog.rememberGroups(
          runtime.projectId,
          shown.map(({ group }) => ({
            itemId: group.itemId,
            ruleKey: group.ruleKey,
            path: group.path,
          })),
        ),
      );
      const next = offset + shown.length;
      return {
        items: shown.map(({ item }) => item),
        nextCursor: next < items.length ? String(next) : null,
        stale: page.truncated,
      };
    }),
    get: Effect.fn("CodeQualitySource.get")(function* (runtime, itemId) {
      const { group, browse } = yield* readGroup(runtime.projectId, itemId, { comments: true });
      const rule = yield* backlog.rule(runtime.projectId, group.ruleKey);
      return toDetail({
        sourceId: runtime.sourceId,
        group: rule === null ? group : { ...group, ruleName: rule.name },
        browse,
        guidance: rule?.guidance ?? null,
      });
    }),
    people: () => Effect.succeed([]),
    create: () =>
      Effect.fail(
        new WorkUnsupported({ detail: "SonarQube issues come from an analysis, not from Work." }),
      ),
    update: () =>
      Effect.fail(new WorkUnsupported({ detail: "Work changes only a SonarQube item's status." })),
    setStatus: Effect.fn("CodeQualitySource.setStatus")(function* (runtime, input, actor) {
      const write = input.status === undefined ? undefined : toCodeQualityWrite(input.status);
      if (write === undefined) {
        return yield* input.status === "done"
          ? new WorkUnsupported({
              detail:
                "SonarQube closes an issue when an analysis of the main branch no longer finds it; Work cannot mark it done.",
            })
          : new WorkUnsupported({
              detail: "A SonarQube item is open, or accepted as won't do with a reason.",
            });
      }
      if (isAgentActor(actor)) {
        return yield* new WorkForbidden({
          detail: "Only the owner accepts or reopens issues on SonarQube.",
        });
      }
      const itemId = input.ref.itemId;
      const { group, browse } = yield* readGroup(runtime.projectId, itemId);
      const current = toSummary(runtime.sourceId, group, browse);
      if (input.expectedRevision !== undefined && current.revision !== input.expectedRevision) {
        return yield* new WorkStale({ itemId, current });
      }
      const keysIn = (...states: ReadonlyArray<CodeQualityBacklogIssue["status"]>) =>
        group.issues.filter((issue) => states.includes(issue.status)).map((issue) => issue.key);
      if (write === "accept") {
        const reason = (input.reason ?? "").trim();
        if (reason.length === 0) {
          return yield* new WorkInvalid({
            detail: "Give a reason; SonarQube records it on each issue it accepts.",
          });
        }
        yield* asWork(backlog.accept(runtime.projectId, keysIn("open"), reason));
      } else {
        yield* asWork(backlog.reopen(runtime.projectId, keysIn("accepted", "false_positive")));
      }
      return yield* summary(runtime, itemId);
    }),
    comment: Effect.fn("CodeQualitySource.comment")(function* (runtime, itemId, body) {
      const { group } = yield* readGroup(runtime.projectId, itemId);
      const issue =
        group.issues.find((candidate) => candidate.status === "open") ?? group.issues[0];
      if (issue === undefined) {
        return yield* new WorkUnsupported({
          detail: "SonarQube reports no issue here any more to comment on.",
        });
      }
      yield* asWork(backlog.comment(runtime.projectId, issue.key, body));
      return { commentId: null };
    }),
    findComment: Effect.fn("CodeQualitySource.findComment")(function* (runtime, itemId, text) {
      const { group } = yield* readGroup(runtime.projectId, itemId, { comments: true });
      const found = group.issues
        .flatMap((issue) => issue.comments)
        .find((comment) => comment.text.includes(text));
      return found === undefined ? Option.none() : Option.some(toComment(found));
    }),
    snapshots: (runtime, itemIds) =>
      Effect.forEach(
        itemIds,
        (itemId) =>
          summary(runtime, itemId).pipe(
            Effect.map((item) => [item]),
            // An item this server never listed is simply absent.
            Effect.catchTags({ WorkItemNotFound: () => Effect.succeed([]) }),
          ),
        { concurrency: SNAPSHOT_CONCURRENCY },
      ).pipe(Effect.map((found) => found.flat())),
  };
};

/** The adapter over the server's code quality service; inert where none is connected. */
export const make = Effect.map(CodeQualityService.CodeQualityService, ({ backlog }) =>
  makeAdapter(backlog),
);

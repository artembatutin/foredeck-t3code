/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; partial layers still die on any method the case did not expect. */
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  AuthSourceControlWriteScope,
} from "@t3tools/contracts/auth";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as ServerSecretStore from "../../../auth/ServerSecretStore.ts";
import * as ProjectStore from "../../../orchestration-v2/ProjectStore.ts";
import * as SqlitePersistence from "../../../persistence/Sqlite.ts";
import * as CodeQualityService from "../CodeQualityService.ts";
import type { CodeQualityActor } from "../errors.ts";
import * as CodeQualityMigrations from "../persistence/CodeQualityMigrations.ts";
import * as CodeQualityStore from "../persistence/CodeQualityStore.ts";

export const SERVER = "https://sonar.acme.test";
export const TOKEN = "squ_test-token-0123456789";
export const alpha = ProjectId.make("project-alpha");
export const beta = ProjectId.make("project-beta");

export const owner: CodeQualityActor = {
  id: "session:owner",
  grants: [AuthOrchestrationReadScope, AuthSettingsWriteScope, AuthSourceControlWriteScope],
  label: "owner",
};
export const reader: CodeQualityActor = {
  id: "session:reader",
  grants: [AuthOrchestrationReadScope],
  label: "owner",
};
export const agent: CodeQualityActor = {
  id: "thread:reviewer",
  grants: [AuthOrchestrationReadScope, AuthSourceControlWriteScope],
  label: "Review of #7",
};

export interface Seen {
  readonly method: string;
  /** Below the server's `api/`, such as `issues/search`. */
  readonly endpoint: string;
  /** Query parameters of a read, form fields of a write. */
  readonly params: URLSearchParams;
  readonly authorization: string | undefined;
}

export interface Answer {
  readonly status?: number;
  readonly body?: unknown;
}

const decoder = new TextDecoder();

/** A fake SonarQube: a handler answers each request, or `"unreachable"` fails the connection. */
export const fakeSonar = (answer: (seen: Seen) => Answer | "unreachable") => {
  const seen: Array<Seen> = [];
  const client = HttpClient.make((request: HttpClientRequest.HttpClientRequest) =>
    Effect.suspend(() => {
      const url = new URL(request.url);
      for (const [name, value] of request.urlParams) {
        if (typeof value === "string") url.searchParams.append(name, value);
      }
      const entry: Seen = {
        method: request.method,
        endpoint: url.pathname.replace(/^.*\/api\//u, ""),
        params:
          request.body._tag === "Uint8Array"
            ? new URLSearchParams(decoder.decode(request.body.body))
            : url.searchParams,
        authorization: request.headers.authorization,
      };
      seen.push(entry);
      const result = answer(entry);
      if (result === "unreachable") {
        return Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({
              request,
              cause: new Error("getaddrinfo ENOTFOUND sonar.acme.test"),
            }),
          }),
        );
      }
      return Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          // oxlint-disable-next-line effecttsgo/global-json-in-effect -- a test fixture's own literal.
          new Response(result.body === undefined ? null : JSON.stringify(result.body), {
            status: result.status ?? 200,
          }),
        ),
      );
    }),
  );
  const calls = (endpoint: string) => seen.filter((entry) => entry.endpoint === endpoint);
  return { seen, calls, layer: Layer.succeed(HttpClient.HttpClient, client) };
};

/**
 * The service over its real store on an in-memory database and a fake SonarQube, with the
 * project and secret stores replaced by maps the test reads directly.
 */
export const makeHarness = (sonar: ReturnType<typeof fakeSonar>) => {
  const secrets = new Map<string, string>();
  const roots = new Map<ProjectId, string>();
  const encoder = new TextEncoder();
  const stores = Layer.mergeAll(
    Layer.mock(ProjectStore.ProjectStoreV2)({
      get: (projectId) =>
        Effect.sync(() => {
          const root = roots.get(projectId);
          return root === undefined
            ? Option.none()
            : Option.some({ projectId, workspaceRoot: root } as ProjectStore.ProjectRow);
        }),
    }),
    Layer.mock(ServerSecretStore.ServerSecretStore)({
      get: (name) =>
        Effect.sync(() => {
          const value = secrets.get(name);
          return value === undefined ? Option.none() : Option.some(encoder.encode(value));
        }),
      set: (name, value) =>
        Effect.sync(() => {
          secrets.set(name, decoder.decode(value));
        }),
      remove: (name) =>
        Effect.sync(() => {
          secrets.delete(name);
        }),
    }),
  );
  const layer = CodeQualityService.layerWith({ readRetries: 0 }).pipe(
    Layer.provideMerge(
      CodeQualityStore.layer.pipe(
        Layer.provide(CodeQualityMigrations.layer),
        Layer.provideMerge(SqlitePersistence.layerMemory),
      ),
    ),
    Layer.provide(stores),
    Layer.provide(sonar.layer),
    Layer.provide(NodeServices.layer),
  );
  return { layer, secrets, roots };
};

/** A project connected to the fake server, saved straight into the stores. */
export const connect = (
  harness: ReturnType<typeof makeHarness>,
  projectId: ProjectId = alpha,
  overrides: { readonly gateBlocksDelivery?: boolean; readonly token?: string | null } = {},
) =>
  Effect.gen(function* () {
    const store = yield* CodeQualityStore.CodeQualityStore;
    yield* store.save({
      projectId,
      serverUrl: SERVER,
      organization: null,
      projectKey: "acme_web",
      gateBlocksDelivery: overrides.gateBlocksDelivery ?? true,
    });
    if (overrides.token !== null) {
      const server = { base: SERVER, host: "sonar.acme.test", cloud: false };
      harness.secrets.set(CodeQualityService.sonarSecretName(server), overrides.token ?? TOKEN);
    }
  });

export const issueJson = (index: number, overrides: Record<string, unknown> = {}) => ({
  key: `issue-${index}`,
  rule: "typescript:S1854",
  severity: "MAJOR",
  component: "acme_web:src/cart.ts",
  line: 10 + index,
  textRange: { startLine: 10 + index, endLine: 10 + index },
  message: `Remove this useless assignment to variable "total${index}".`,
  issueStatus: "OPEN",
  impacts: [{ softwareQuality: "MAINTAINABILITY", severity: "MEDIUM" }],
  transitions: ["accept", "falsepositive"],
  ...overrides,
});

export interface SonarWorld {
  /** Null for a pull request SonarQube has not analysed. */
  analysisDate: string | null;
  gate: string;
  issues: ReadonlyArray<ReturnType<typeof issueJson>>;
  /** False where the edition has no pull request analysis at all. */
  pullRequests: boolean;
  branches: ReadonlyArray<string>;
  status: number;
  unreachable: boolean;
}

export const world = (overrides: Partial<SonarWorld> = {}): SonarWorld => ({
  analysisDate: "2026-11-20T10:00:00+0000",
  gate: "OK",
  issues: [],
  pullRequests: true,
  branches: [],
  status: 200,
  unreachable: false,
  ...overrides,
});

const CONDITIONS = [
  {
    status: "ERROR",
    metricKey: "new_coverage",
    comparator: "LT",
    errorThreshold: "80",
    actualValue: "61.5",
  },
  {
    status: "OK",
    metricKey: "new_duplicated_lines_density",
    comparator: "GT",
    errorThreshold: "3",
  },
];

/** SonarQube Server's answers for one project with pull request #7, as the world describes it. */
export const sonarRoutes =
  (state: SonarWorld) =>
  (seen: Seen): Answer | "unreachable" => {
    if (state.unreachable) return "unreachable";
    if (state.status !== 200) return { status: state.status, body: { errors: [{ msg: "Nope" }] } };
    switch (seen.endpoint) {
      case "project_pull_requests/list":
        return state.pullRequests
          ? {
              body: {
                pullRequests:
                  state.analysisDate === null
                    ? []
                    : [{ key: "7", branch: "feature/cart", analysisDate: state.analysisDate }],
              },
            }
          : {
              status: 404,
              body: { errors: [{ msg: "Unknown url : /api/project_pull_requests/list" }] },
            };
      case "project_branches/list":
        return {
          body: {
            branches: state.branches.map((name) => ({
              name,
              analysisDate: state.analysisDate ?? undefined,
            })),
          },
        };
      case "qualitygates/project_status":
        return {
          body: {
            projectStatus: {
              status: state.gate,
              conditions: state.gate === "ERROR" ? CONDITIONS : [],
            },
          },
        };
      case "issues/search": {
        const statuses = (seen.params.get("issueStatuses") ?? "").split(",");
        const matching = state.issues.filter((issue) => statuses.includes(issue.issueStatus));
        const size = Number(seen.params.get("ps"));
        const page = Number(seen.params.get("p") ?? "1");
        return {
          body: {
            paging: { pageIndex: page, pageSize: size, total: matching.length },
            issues: matching.slice((page - 1) * size, page * size),
            components: [
              { key: "acme_web:src/cart.ts", path: "src/cart.ts" },
              { key: "acme_web:src/price.ts", path: "src/price.ts" },
            ],
            rules: [{ key: "typescript:S1854", name: "Unused assignments should be removed" }],
          },
        };
      }
      case "measures/component_tree":
        return {
          body: {
            paging: { total: 2 },
            components: [
              {
                key: "acme_web:src/cart.ts",
                path: "src/cart.ts",
                measures: [{ metric: "new_uncovered_lines", period: { value: "2" } }],
              },
              {
                key: "acme_web:src/price.ts",
                path: "src/price.ts",
                measures: [{ metric: "new_uncovered_lines", period: { value: "0" } }],
              },
            ],
          },
        };
      case "sources/lines":
        return {
          body: {
            sources: [
              { line: 10, lineHits: 3, isNew: true },
              { line: 11, lineHits: 0, isNew: true },
              { line: 12, lineHits: 1, conditions: 2, coveredConditions: 1, isNew: true },
              { line: 40, lineHits: 0, isNew: false },
              { line: 41, isNew: true },
            ],
          },
        };
      case "rules/show":
        return {
          body: {
            rule: {
              key: seen.params.get("key"),
              name: "Unused assignments should be removed",
              descriptionSections: [
                { key: "root_cause", content: "<p>A dead store is <b>useless</b>.</p>" },
                { key: "how_to_fix", content: "<p>Remove the assignment.</p>" },
              ],
            },
          },
        };
      case "authentication/validate":
        return { body: { valid: true } };
      case "components/show":
        return { body: { component: { key: "acme_web" } } };
      default:
        return { body: {} };
    }
  };

import { assert, describe, it } from "@effect/vitest";
import type { PullRequestCheck } from "@t3tools/contracts/pullRequest";
import type { ThreadPullRequestWatch } from "@t3tools/contracts/threadPullRequest";
import { rollupCheckStatuses } from "@t3tools/source-control-core/server/pullRequestChecks";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import {
  evaluatePullRequestWatch,
  pullRequestWatchMessage,
} from "../../orchestration-v2/pullRequestWatch.ts";
import type { PullRequestChecksRead } from "../pull-request-checks/index.ts";
import * as CodeQualityService from "./CodeQualityService.ts";
import { GATE_CHECK_NAME } from "./gate.ts";
import {
  agent,
  alpha,
  beta,
  connect,
  fakeSonar,
  issueJson,
  makeHarness,
  owner,
  reader,
  SERVER,
  sonarRoutes,
  TOKEN,
  world,
} from "./testkit/fakeSonar.ts";

const pullRequest = {
  projectId: alpha,
  host: "gitlab.acme.test",
  repository: "acme/web",
  number: 7,
};
const build = { name: "build", status: "success", description: null, url: null } as const;
const read = (overrides: Partial<PullRequestChecksRead> = {}): PullRequestChecksRead => ({
  ...pullRequest,
  host: "gitlab.acme.test",
  repository: "acme/web",
  workspaceRoot: "/repo",
  checks: [build],
  ...overrides,
});

const setup = (state = world()) => {
  const sonar = fakeSonar(sonarRoutes(state));
  const harness = makeHarness(sonar);
  return { state, sonar, harness };
};

const gateOf = (checks: ReadonlyArray<PullRequestCheck>) =>
  checks.find((check) => check.name === GATE_CHECK_NAME);

describe("CodeQualityService.checks", () => {
  it.effect("returns the host's checks untouched for a project with no connection", () => {
    const { sonar, harness } = setup();
    return Effect.gen(function* () {
      const service = yield* CodeQualityService.CodeQualityService;
      assert.deepStrictEqual(yield* service.checks(read()), [build]);
      assert.strictEqual(sonar.seen.length, 0);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("falls back to the source branch where the edition analyses no pull requests", () => {
    const { state, sonar, harness } = setup(
      world({ pullRequests: false, branches: ["feature/cart"] }),
    );
    return Effect.gen(function* () {
      yield* connect(harness);
      const service = yield* CodeQualityService.CodeQualityService;
      // A checks-only read does not name the branch, so nothing can be said of the edition yet.
      assert.strictEqual(
        gateOf(yield* service.checks(read()))?.description,
        "Not available on this edition",
      );
      const gate = gateOf(yield* service.checks(read({ headBranch: "feature/cart" })));
      assert.strictEqual(gate?.status, "success");
      assert.strictEqual(
        gate?.description,
        "Quality gate passed (analysis of branch feature/cart)",
      );
      assert.strictEqual(
        sonar.calls("qualitygates/project_status")[0]?.params.get("branch"),
        "feature/cart",
      );
      state.branches = [];
      state.analysisDate = "2026-11-21T10:00:00+0000";
      const neutral = gateOf(yield* service.checks(read()));
      assert.strictEqual(neutral?.status, "neutral");
      assert.strictEqual(neutral?.description, "Not available on this edition");
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect.each([
    ["a refused token", { status: 401 }, "refused the token"],
    ["a forbidden project", { status: 403 }, "Nope"],
    ["an unreachable server", { unreachable: true }, "Could not reach SonarQube"],
  ] as const)("reports %s as unknown without touching the rollup", ([, failure, says]) => {
    const { harness } = setup(world(failure));
    return Effect.gen(function* () {
      yield* connect(harness);
      const service = yield* CodeQualityService.CodeQualityService;
      for (const checks of [[], [build], [{ ...build, status: "pending" as const }]]) {
        const merged = yield* service.checks(read({ checks }));
        const gate = gateOf(merged);
        assert.strictEqual(gate?.status, "neutral");
        assert.include(gate?.description ?? "", "Unknown: ");
        assert.include(gate?.description ?? "", says);
        assert.strictEqual(
          rollupCheckStatuses(merged.map((check) => check.status)),
          rollupCheckStatuses(checks.map((check) => check.status)),
        );
      }
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("says a missing token is the thing to fix", () => {
    const { sonar, harness } = setup();
    return Effect.gen(function* () {
      yield* connect(harness, alpha, { token: null });
      const service = yield* CodeQualityService.CodeQualityService;
      const gate = gateOf(yield* service.checks(read()));
      assert.strictEqual(gate?.status, "neutral");
      assert.include(gate?.description ?? "", "Add a SonarQube token for sonar.acme.test");
      assert.strictEqual(sonar.seen.length, 0);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("turns a failing gate into the feedback a watching thread is woken with", () => {
    const issues = Array.from({ length: 25 }, (_, index) => issueJson(index));
    const { sonar, harness } = setup(world({ gate: "ERROR", issues }));
    return Effect.gen(function* () {
      yield* connect(harness);
      const service = yield* CodeQualityService.CodeQualityService;
      const checks = yield* service.checks(read());
      const gate = gateOf(checks);
      assert.strictEqual(gate?.status, "failure");
      assert.strictEqual(sonar.calls("issues/search")[0]?.params.get("ps"), "20");
      assert.strictEqual(sonar.calls("issues/search")[0]?.params.get("pullRequest"), "7");

      const watch: ThreadPullRequestWatch = {
        startedAt: "2026-11-20T09:00:00.000Z",
        headSha: null,
        failedChecks: [],
        passed: false,
        passedChecks: [],
        remarksThrough: "2026-11-20T09:00:00.000Z",
        remarkIds: [],
        conflicting: false,
        wakes: 0,
      };
      const report = evaluatePullRequestWatch(
        watch,
        {
          headSha: "abc1234",
          mergeability: "mergeable",
          capabilities: {},
          author: null,
          checks,
        } as unknown as Parameters<typeof evaluatePullRequestWatch>[1],
        [],
        0,
      );
      const wake = pullRequestWatchMessage({
        number: 7,
        url: "https://gitlab.acme.test/acme/web/-/merge_requests/7",
        baseBranch: "main",
        headSha: "abc1234",
        report,
      });
      // Factory reads a wake that is not a "completed" notice as feedback to act on.
      assert.strictEqual(wake.notification.outcome, "failed");
      assert.include(
        wake.text,
        `  - ${GATE_CHECK_NAME} ${SERVER}/dashboard?id=acme_web&pullRequest=7`,
      );
      assert.include(wake.text, "    - new_coverage: 61.5 (required: at least 80)");
      assert.include(wake.text, "    New-code issues (first 20 of 25):");
      assert.include(
        wake.text,
        '    - src/cart.ts:10 [typescript:S1854] Remove this useless assignment to variable "total0".',
      );
      assert.notInclude(wake.text, "total20");
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("asks for the gate once per analysis", () => {
    const { state, sonar, harness } = setup(world({ gate: "ERROR", issues: [issueJson(1)] }));
    return Effect.gen(function* () {
      yield* connect(harness);
      const service = yield* CodeQualityService.CodeQualityService;
      yield* service.checks(read());
      yield* service.checks(read());
      assert.strictEqual(sonar.calls("project_pull_requests/list").length, 2);
      assert.strictEqual(sonar.calls("qualitygates/project_status").length, 1);
      state.analysisDate = "2026-11-21T10:00:00+0000";
      state.gate = "OK";
      assert.strictEqual(gateOf(yield* service.checks(read()))?.status, "success");
      assert.strictEqual(sonar.calls("qualitygates/project_status").length, 2);
    }).pipe(Effect.provide(harness.layer));
  });
});

describe("CodeQualityService.annotations", () => {
  it.effect("pages through every issue and maps each to its file, line and other locations", () => {
    const flows = [
      {
        locations: [
          { component: "acme_web:src/price.ts", textRange: { startLine: 4 }, msg: "Source" },
          { component: "acme_web:src/cart.ts", textRange: { startLine: 30 }, msg: "Sink" },
        ],
      },
    ];
    const issues = [
      issueJson(0, { flows, line: undefined, textRange: { startLine: 22, endLine: 24 } }),
      issueJson(1, { component: "acme_web:src/price.ts", line: 3 }),
      issueJson(2, { line: undefined, textRange: undefined }),
      issueJson(3, { issueStatus: "ACCEPTED" }),
      ...Array.from({ length: 600 }, (_, index) =>
        issueJson(100 + index, { component: "acme_web:src/other.ts" }),
      ),
    ];
    const { sonar, harness } = setup(world({ issues }));
    return Effect.gen(function* () {
      yield* connect(harness);
      const service = yield* CodeQualityService.CodeQualityService;
      const result = yield* service.annotations(owner, { ...pullRequest, paths: ["src/cart.ts"] });
      assert.strictEqual(result.availability, "ready");
      assert.strictEqual(result.analysisId, "2026-11-20T10:00:00+0000@");
      assert.deepStrictEqual(
        sonar.calls("issues/search").map((call) => [call.params.get("p"), call.params.get("ps")]),
        [
          ["1", "500"],
          ["2", "500"],
        ],
      );
      // Only the file in view comes back, though 604 issues were read.
      assert.deepStrictEqual(
        result.files.map((file) => file.path),
        ["src/cart.ts"],
      );
      const [cart] = result.files;
      assert.deepStrictEqual(
        cart?.issues.map((issue) => [issue.key, issue.line, issue.endLine, issue.status]),
        [
          ["issue-0", 22, 24, "open"],
          ["issue-2", null, null, "open"],
          ["issue-3", 13, 13, "accepted"],
        ],
      );
      assert.deepStrictEqual(cart?.issues[0]?.locations, [
        { path: "src/price.ts", line: 4, message: "Source" },
        { path: "src/cart.ts", line: 30, message: "Sink" },
      ]);
      assert.strictEqual(cart?.issues[0]?.ruleName, "Unused assignments should be removed");
      assert.deepStrictEqual(cart?.issues[0]?.impacts, [
        { softwareQuality: "MAINTAINABILITY", severity: "MEDIUM" },
      ]);
      assert.isTrue(result.canTriage);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("reads line coverage only for changed files in view that tests miss", () => {
    const { sonar, harness } = setup();
    return Effect.gen(function* () {
      yield* connect(harness);
      const service = yield* CodeQualityService.CodeQualityService;
      const result = yield* service.annotations(owner, {
        ...pullRequest,
        // price.ts is changed and fully covered; README.md is not in the analysis at all.
        paths: ["src/cart.ts", "src/price.ts", "README.md"],
      });
      assert.deepStrictEqual(
        sonar.calls("sources/lines").map((call) => call.params.get("key")),
        ["acme_web:src/cart.ts"],
      );
      assert.strictEqual(sonar.calls("sources/lines")[0]?.params.get("pullRequest"), "7");
      // Line 40 is uncovered but unchanged, and line 41 is new but not coverable.
      assert.deepStrictEqual(result.files, [
        {
          path: "src/cart.ts",
          issues: [],
          coverage: [
            { line: 11, state: "uncovered" },
            { line: 12, state: "partial" },
          ],
        },
      ]);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("reads an analysis once and again only after a checks read sees a new one", () => {
    const { state, sonar, harness } = setup(world({ issues: [issueJson(1)] }));
    const counts = () =>
      ["issues/search", "measures/component_tree", "sources/lines"].map(
        (endpoint) => sonar.calls(endpoint).length,
      );
    return Effect.gen(function* () {
      yield* connect(harness);
      const service = yield* CodeQualityService.CodeQualityService;
      const input = { ...pullRequest, paths: ["src/cart.ts"] };
      yield* service.checks(read());
      yield* service.annotations(owner, input);
      assert.deepStrictEqual(counts(), [1, 1, 1]);
      yield* service.annotations(owner, input);
      yield* service.annotations(owner, { ...pullRequest, paths: ["src/cart.ts", "src/price.ts"] });
      yield* service.checks(read());
      yield* service.annotations(owner, input);
      assert.deepStrictEqual(counts(), [1, 1, 1]);

      // SonarQube analysed again, but nothing has read the checks since: annotations stay put.
      state.analysisDate = "2026-11-21T10:00:00+0000";
      state.issues = [issueJson(1), issueJson(2)];
      const stale = yield* service.annotations(owner, input);
      assert.strictEqual(stale.files[0]?.issues.length, 1);
      assert.deepStrictEqual(counts(), [1, 1, 1]);

      yield* service.checks(read());
      const fresh = yield* service.annotations(owner, input);
      assert.strictEqual(fresh.analysisId, "2026-11-21T10:00:00+0000@");
      assert.strictEqual(fresh.files[0]?.issues.length, 2);
      assert.deepStrictEqual(counts(), [2, 2, 2]);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect(
    "answers a project with no connection, and a server it cannot ask, without failing",
    () => {
      const { state, harness } = setup();
      return Effect.gen(function* () {
        const service = yield* CodeQualityService.CodeQualityService;
        const input = { ...pullRequest, paths: ["src/cart.ts"] };
        assert.strictEqual(
          (yield* service.annotations(owner, input)).availability,
          "not_configured",
        );
        yield* connect(harness);
        state.status = 401;
        const unknown = yield* service.annotations(owner, input);
        assert.strictEqual(unknown.availability, "unknown");
        assert.include(unknown.message ?? "", "refused the token");
      }).pipe(Effect.provide(harness.layer));
    },
  );
});

describe("CodeQualityService triage", () => {
  const input = { ...pullRequest, issueKey: "issue-1" };

  it.effect.each([
    ["accept", "accept", "accepted"],
    ["false_positive", "falsepositive", "false_positive"],
  ] as const)("posts the reason before it applies %s", ([action, transition, status]) => {
    const { sonar, harness } = setup(world({ issues: [issueJson(1)] }));
    return Effect.gen(function* () {
      yield* connect(harness);
      const service = yield* CodeQualityService.CodeQualityService;
      yield* service.annotations(owner, { ...pullRequest, paths: ["src/cart.ts"] });
      const before = sonar.seen.length;
      const result = yield* service.triage(owner, {
        ...input,
        action,
        reason: " Generated code. ",
      });
      assert.deepStrictEqual(result, { issueKey: "issue-1", status });
      assert.deepStrictEqual(
        sonar.seen.slice(before).map((call) => [call.method, call.endpoint, [...call.params]]),
        [
          [
            "POST",
            "issues/add_comment",
            [
              ["issue", "issue-1"],
              ["text", "Generated code."],
            ],
          ],
          [
            "POST",
            "issues/do_transition",
            [
              ["issue", "issue-1"],
              ["transition", transition],
            ],
          ],
        ],
      );
      assert.strictEqual(sonar.seen.at(-1)?.authorization, `Bearer ${TOKEN}`);
      // The annotation shows the new status without waiting for another analysis.
      const shown = yield* service.annotations(owner, { ...pullRequest, paths: ["src/cart.ts"] });
      assert.strictEqual(shown.files[0]?.issues[0]?.status, status);

      const reopened = yield* service.triage(owner, { ...input, action: "reopen" });
      assert.deepStrictEqual(reopened, { issueKey: "issue-1", status: "open" });
      assert.deepStrictEqual(
        sonar.seen.slice(before + 2).map((call) => [call.endpoint, call.params.get("transition")]),
        [["issues/do_transition", "reopen"]],
      );
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("refuses before any request without a reason, the permission, or the owner", () => {
    const { sonar, harness } = setup(world({ issues: [issueJson(1)] }));
    return Effect.gen(function* () {
      yield* connect(harness);
      const service = yield* CodeQualityService.CodeQualityService;
      const refused = [
        yield* service
          .triage(owner, { ...input, action: "accept", reason: "  " })
          .pipe(Effect.flip),
        yield* service.triage(owner, { ...input, action: "false_positive" }).pipe(Effect.flip),
        yield* service.triage(reader, { ...input, action: "reopen" }).pipe(Effect.flip),
        yield* service
          .triage(agent, { ...input, action: "false_positive", reason: "x" })
          .pipe(Effect.flip),
      ];
      assert.deepStrictEqual(
        refused.map((error) => error._tag),
        [
          "CodeQualityInvalid",
          "CodeQualityInvalid",
          "CodeQualityPermissionDenied",
          "CodeQualityForbidden",
        ],
      );
      assert.strictEqual(sonar.seen.length, 0);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("keeps an agent's false positive as a proposal until the owner applies it", () => {
    const { sonar, harness } = setup(world({ issues: [issueJson(1)] }));
    return Effect.gen(function* () {
      yield* connect(harness);
      const service = yield* CodeQualityService.CodeQualityService;
      yield* service.proposeFalsePositive(agent, {
        projectId: alpha,
        number: 7,
        issueKey: "issue-1",
        reason: "The value is read by the template.",
      });
      assert.strictEqual(sonar.calls("issues/do_transition").length, 0);
      assert.strictEqual(sonar.calls("issues/add_comment").length, 0);
      const paths = { ...pullRequest, paths: ["src/cart.ts"] };
      const proposal = (yield* service.annotations(owner, paths)).files[0]?.issues[0]?.proposal;
      assert.strictEqual(proposal?.reason, "The value is read by the template.");
      assert.strictEqual(proposal?.proposedBy, "Review of #7");
      const missing = yield* service
        .proposeFalsePositive(agent, { projectId: alpha, number: 7, issueKey: "nope", reason: "x" })
        .pipe(Effect.flip);
      assert.strictEqual(missing._tag, "CodeQualityNotFound");

      yield* service.triage(owner, {
        ...input,
        action: "false_positive",
        reason: proposal?.reason ?? "",
      });
      const applied = (yield* service.annotations(owner, paths)).files[0]?.issues[0];
      assert.strictEqual(applied?.status, "false_positive");
      assert.isUndefined(applied?.proposal);
    }).pipe(Effect.provide(harness.layer));
  });
});

describe("CodeQualityService connection", () => {
  const save = { projectId: alpha, serverUrl: `${SERVER}/`, projectKey: "acme_web" };

  it.effect("stores one token per server, which a second project reuses", () => {
    const { sonar, harness } = setup();
    return Effect.gen(function* () {
      const service = yield* CodeQualityService.CodeQualityService;
      const first = yield* service.saveConnection(owner, { ...save, apiToken: TOKEN });
      assert.isTrue(first.gateBlocksDelivery);
      assert.strictEqual(first.serverUrl, SERVER);
      const second = yield* service.saveConnection(owner, {
        ...save,
        projectId: beta,
        serverUrl: "https://SONAR.acme.test",
        projectKey: "acme_api",
      });
      assert.isTrue(second.hasToken);
      assert.deepStrictEqual([...harness.secrets.values()], [TOKEN]);

      yield* service.checks(read({ projectId: beta }));
      assert.strictEqual(sonar.seen.at(-1)?.authorization, `Bearer ${TOKEN}`);
      assert.strictEqual(
        sonar.calls("qualitygates/project_status")[0]?.params.get("projectKey"),
        "acme_api",
      );

      // The token goes only when the last project on the server does.
      yield* service.removeConnection(owner, { projectId: alpha });
      assert.strictEqual(harness.secrets.size, 1);
      yield* service.removeConnection(owner, { projectId: beta });
      assert.strictEqual(harness.secrets.size, 0);
      assert.isNull((yield* service.getConnection(owner, { projectId: beta })).connection);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("never returns the token to a client", () => {
    const { harness } = setup(world({ gate: "ERROR", issues: [issueJson(1)] }));
    return Effect.gen(function* () {
      const service = yield* CodeQualityService.CodeQualityService;
      const payloads = [
        yield* service.saveConnection(owner, { ...save, apiToken: TOKEN }),
        yield* service.getConnection(owner, { projectId: alpha }),
        yield* service.testConnection(owner, { ...save, apiToken: TOKEN, triage: true }),
        yield* service.checks(read()),
        yield* service.annotations(owner, { ...pullRequest, paths: ["src/cart.ts"] }),
        yield* service.describeIssue(owner, { projectId: alpha, number: 7, issueKey: "issue-1" }),
        yield* service.report(agent, { projectId: alpha, number: 7 }),
        yield* service.triage(owner, {
          ...pullRequest,
          issueKey: "issue-1",
          action: "accept",
          reason: "ok",
        }),
      ];
      assert.notInclude(JSON.stringify(payloads), TOKEN);
      assert.notInclude(JSON.stringify(payloads), "squ_");
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("tests what was entered without saving it", () => {
    const { state, sonar, harness } = setup(world({ issues: [issueJson(1)] }));
    return Effect.gen(function* () {
      const service = yield* CodeQualityService.CodeQualityService;
      const ok = yield* service.testConnection(owner, { ...save, apiToken: TOKEN, triage: true });
      assert.deepStrictEqual(
        [ok.ok, ok.server, ok.token, ok.project, ok.browse, ok.administerIssues],
        [true, "ok", "ok", "ok", "ok", "ok"],
      );
      assert.strictEqual(harness.secrets.size, 0);
      assert.isNull((yield* service.getConnection(owner, { projectId: alpha })).connection);

      state.issues = [issueJson(1, { transitions: ["confirm"] })];
      const reads = yield* service.testConnection(owner, {
        ...save,
        apiToken: TOKEN,
        triage: true,
      });
      assert.deepStrictEqual(
        [reads.ok, reads.browse, reads.administerIssues],
        [false, "ok", "failed"],
      );

      state.status = 401;
      const refused = yield* service.testConnection(owner, { ...save, apiToken: TOKEN });
      assert.deepStrictEqual([refused.ok, refused.server, refused.token], [false, "ok", "failed"]);
      state.unreachable = true;
      const down = yield* service.testConnection(owner, { ...save, apiToken: TOKEN });
      assert.deepStrictEqual([down.ok, down.server, down.token], [false, "failed", "unknown"]);

      const before = sonar.seen.length;
      const plain = yield* service.testConnection(owner, {
        ...save,
        serverUrl: "http://sonar.acme.test",
      });
      assert.deepStrictEqual([plain.ok, plain.server], [false, "failed"]);
      assert.include(plain.message, "https");
      const denied = yield* service.testConnection(reader, save).pipe(Effect.flip);
      assert.strictEqual(denied._tag, "CodeQualityPermissionDenied");
      assert.strictEqual(sonar.seen.length, before);
    }).pipe(Effect.provide(harness.layer));
  });
});

describe("CodeQualityService for agents and reviewers", () => {
  it.effect("caps an agent's report and carries each rule's guidance as plain text", () => {
    const issues = Array.from({ length: 40 }, (_, index) => issueJson(index));
    const { sonar, harness } = setup(world({ gate: "ERROR", issues }));
    return Effect.gen(function* () {
      yield* connect(harness);
      const service = yield* CodeQualityService.CodeQualityService;
      const report = yield* service.report(agent, { projectId: alpha, number: 7 });
      assert.strictEqual(report.gate?.status, "ERROR");
      assert.strictEqual(report.issues.length, CodeQualityService.REPORT_ISSUE_LIMIT);
      assert.strictEqual(report.issueTotal, 40);
      assert.deepStrictEqual(report.rules, [
        {
          key: "typescript:S1854",
          name: "Unused assignments should be removed",
          guidance:
            "Why this is an issue:\nA dead store is useless.\nHow to fix it:\nRemove the assignment.",
        },
      ]);
      yield* service.report(agent, { projectId: alpha, number: 7 });
      yield* service.describeIssue(owner, { projectId: alpha, number: 7, issueKey: "issue-1" });
      assert.strictEqual(sonar.calls("rules/show").length, 1);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("gives a reviewer the unresolved issues, and nothing when there are none", () => {
    const { state, harness } = setup(
      world({ gate: "ERROR", issues: [issueJson(1), issueJson(2, { issueStatus: "ACCEPTED" })] }),
    );
    return Effect.gen(function* () {
      const service = yield* CodeQualityService.CodeQualityService;
      assert.isNull(yield* service.reviewEvidence({ projectId: alpha, number: 7 }));
      yield* connect(harness);
      const evidence = Option.fromNullishOr(
        yield* service.reviewEvidence({ projectId: alpha, number: 7 }),
      );
      assert.isTrue(Option.isSome(evidence));
      const text = Option.getOrElse(evidence, () => "");
      assert.include(text, "quality gate failed, 1 unresolved new-code issue.");
      assert.include(
        text,
        '- src/cart.ts:11 [typescript:S1854] Remove this useless assignment to variable "total1".',
      );
      assert.notInclude(text, "total2");
      assert.include(text, "Do not approve while SonarQube flags the change");
      state.gate = "OK";
      state.issues = [];
      assert.isNull(yield* service.reviewEvidence({ projectId: alpha, number: 7 }));
      state.unreachable = true;
      assert.isNull(yield* service.reviewEvidence({ projectId: alpha, number: 7 }));
    }).pipe(Effect.provide(harness.layer));
  });
});

describe("CodeQualityService backlog", () => {
  it.effect("reads the main branch's issues through the filter, with the stored token", () => {
    const { sonar, harness } = setup(
      world({ issues: [issueJson(1), issueJson(2, { issueStatus: "ACCEPTED" })] }),
    );
    return Effect.gen(function* () {
      yield* connect(harness);
      const { backlog } = yield* CodeQualityService.CodeQualityService;
      const page = yield* backlog.issues(alpha, {
        statuses: ["open"],
        severities: ["BLOCKER", "HIGH"],
        softwareQualities: ["SECURITY"],
        ruleKeys: [],
        file: "src/cart.ts",
      });
      assert.deepStrictEqual(
        page.issues.map(({ key, path, status }) => [key, path, status]),
        [["issue-1", "src/cart.ts", "open"]],
      );
      assert.deepStrictEqual(page.browse, {
        base: SERVER,
        host: "sonar.acme.test",
        projectKey: "acme_web",
      });
      const [search] = sonar.calls("issues/search");
      // No branch and no pull request: SonarQube answers for the main branch.
      assert.deepStrictEqual(
        ["branch", "pullRequest", "rules"].map((name) => search?.params.has(name)),
        [false, false, false],
      );
      assert.deepStrictEqual(
        ["components", "issueStatuses", "impactSeverities", "impactSoftwareQualities"].map((name) =>
          search?.params.get(name),
        ),
        ["acme_web:src/cart.ts", "OPEN,CONFIRMED", "BLOCKER,HIGH", "SECURITY"],
      );
      assert.strictEqual(search?.authorization, `Bearer ${TOKEN}`);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("posts the reason on every issue before it accepts it, and refuses without one", () => {
    const { sonar, harness } = setup();
    return Effect.gen(function* () {
      yield* connect(harness);
      const { backlog } = yield* CodeQualityService.CodeQualityService;
      const refused = yield* backlog.accept(alpha, ["issue-1"], "  ").pipe(Effect.flip);
      assert.strictEqual(refused._tag, "CodeQualityInvalid");
      assert.deepStrictEqual(sonar.seen, []);

      yield* backlog.accept(alpha, ["issue-1", "issue-2"], "Test fixture.");
      yield* backlog.reopen(alpha, ["issue-1"]);
      assert.deepStrictEqual(
        sonar.seen.map((call) => [
          call.endpoint,
          call.params.get("issue"),
          call.params.get("text") ?? call.params.get("transition"),
        ]),
        [
          ["issues/add_comment", "issue-1", "Test fixture."],
          ["issues/do_transition", "issue-1", "accept"],
          ["issues/add_comment", "issue-2", "Test fixture."],
          ["issues/do_transition", "issue-2", "accept"],
          ["issues/do_transition", "issue-1", "reopen"],
        ],
      );
    }).pipe(Effect.provide(harness.layer));
  });
});

import { assert, describe, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { type WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type { CodeQualityBacklog, CodeQualityBacklogIssue } from "../../../code-quality/index.ts";
import { agent, owner } from "../../testkit/fakes.ts";
import type { WorkSourceRuntime } from "../WorkSourceAdapter.ts";
import { makeAdapter } from "./CodeQualitySource.ts";
import { backlogIdentity, groupIssues, groupItemId, matchesPath } from "./grouping.ts";

const sourceId = WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4");
const projectId = ProjectId.make("p");
const config = {
  kind: "code-quality",
  severities: ["BLOCKER", "HIGH"],
  softwareQualities: ["SECURITY"],
  ruleKeys: [],
} as const;

const runtime = (overrides: Partial<WorkSourceRuntime> = {}): WorkSourceRuntime => ({
  sourceId,
  projectId,
  kind: "code-quality",
  identity: backlogIdentity(config),
  config,
  rootPath: "/repo",
  secret: undefined,
  interactive: false,
  ...overrides,
});

const issue = (
  key: string,
  overrides: Partial<CodeQualityBacklogIssue> = {},
): CodeQualityBacklogIssue => ({
  key,
  ruleKey: "java:S2068",
  ruleName: "Credentials should not be hard-coded",
  path: "src/auth/Login.java",
  line: 12,
  message: `'password' detected in ${key}.`,
  status: "open",
  severities: ["BLOCKER"],
  softwareQualities: ["SECURITY"],
  updatedAt: "2026-11-20T10:00:00+0000",
  comments: [],
  ...overrides,
});

const STATES = { open: "open", accepted: "accepted" } as const;

/** A SonarQube that holds `issues` and applies what is written to them, as the service would. */
const fakeBacklog = (issues: Array<CodeQualityBacklogIssue>) => {
  const groups = new Map<string, { itemId: string; ruleKey: string; path: string }>();
  const writes: Array<ReadonlyArray<string>> = [];
  const queries: Array<Parameters<CodeQualityBacklog["issues"]>[1]> = [];
  const browse = { base: "https://sonar.acme.test", host: "sonar.acme.test", projectKey: "web" };
  const set = (keys: ReadonlyArray<string>, status: CodeQualityBacklogIssue["status"]) => {
    for (const [index, current] of issues.entries()) {
      if (keys.includes(current.key)) issues[index] = { ...current, status };
    }
  };
  const backlog: CodeQualityBacklog = {
    check: () => Effect.succeed(browse),
    issues: (_project, query) =>
      Effect.sync(() => {
        queries.push(query);
        return {
          issues: issues.filter(
            (candidate) =>
              query.statuses.includes(candidate.status) &&
              (query.file === undefined || candidate.path === query.file) &&
              (query.ruleKeys === undefined ||
                query.ruleKeys.length === 0 ||
                query.ruleKeys.includes(candidate.ruleKey)),
          ),
          truncated: false,
          browse,
        };
      }),
    accept: (_project, keys, reason) =>
      Effect.sync(() => {
        writes.push(["accept", reason, ...keys]);
        set(keys, STATES.accepted);
      }),
    reopen: (_project, keys) =>
      Effect.sync(() => {
        writes.push(["reopen", ...keys]);
        set(keys, STATES.open);
      }),
    comment: (_project, key, text) => Effect.sync(() => void writes.push(["comment", key, text])),
    rule: () => Effect.succeed({ name: "Credentials should not be hard-coded", guidance: "Why" }),
    rememberGroups: (_project, remembered) =>
      Effect.sync(() => {
        for (const group of remembered) groups.set(group.itemId, group);
      }),
    group: (_project, itemId) => Effect.sync(() => Option.fromNullishOr(groups.get(itemId))),
  };
  return { backlog, writes, queries, issues };
};

const failure = <A, E>(effect: Effect.Effect<A, E>) => Effect.flip(effect);

describe("SonarQube backlog grouping", () => {
  it("makes one item of a rule's issues in a file, however many there are", () => {
    const many = Array.from({ length: 300 }, (_, index) => issue(`a-${index}`));
    const groups = groupIssues([
      ...many,
      issue("b-1", { path: "src/auth/Token.java" }),
      issue("c-1", { ruleKey: "java:S5145", ruleName: "Logging should not be vulnerable" }),
      // An issue on the project itself names no file to fix.
      issue("d-1", { path: null }),
    ]);
    assert.deepStrictEqual(
      groups.map((group) => [group.ruleKey, group.path, group.issues.length]),
      [
        ["java:S2068", "src/auth/Login.java", 300],
        ["java:S2068", "src/auth/Token.java", 1],
        ["java:S5145", "src/auth/Login.java", 1],
      ],
    );
    assert.strictEqual(groups[0]?.itemId, groupItemId("java:S2068", "src/auth/Login.java"));
    assert.match(groups[0]?.itemId ?? "", /^cq-[0-9a-f]{24}$/);
    assert.strictEqual(new Set(groups.map((group) => group.itemId)).size, 3);
  });

  it.each([
    [undefined, "src/auth/Login.java", true],
    ["src/auth", "src/auth/Login.java", true],
    ["src/auth/", "src/authz/Login.java", false],
    ["src/*/Login.java", "src/auth/Login.java", true],
    ["src/*/Login.java", "src/auth/deep/Login.java", false],
    ["**/*.java", "src/auth/deep/Login.java", true],
    ["**/*.java", "Login.java", true],
    ["src/**", "test/Login.java", false],
    ["src/a+b/**", "src/a+b/x.ts", true],
  ] as const)("keeps files inside the path filter %s: %s", (filter, path, expected) => {
    assert.strictEqual(matchesPath(filter, path), expected);
  });
});

describe("the SonarQube backlog source", () => {
  it.effect("lists one item per rule and file, filtered by the source's config", () => {
    const fake = fakeBacklog([
      issue("a-1"),
      issue("a-2", { line: 40, severities: ["HIGH"] }),
      issue("b-1", { path: "test/Fixture.java" }),
    ]);
    const adapter = makeAdapter(fake.backlog);
    return Effect.gen(function* () {
      const listed = yield* adapter.list(runtime({ config: { ...config, pathFilter: "src/**" } }), {
        sourceId,
        limit: 50,
      });
      assert.deepStrictEqual(
        listed.items.map((item) => ({
          kind: item.kind,
          key: item.key,
          title: item.title,
          status: item.status,
          priority: item.priority,
          labels: item.labels,
          url: item.url,
          updatedAt: item.updatedAt,
        })),
        [
          {
            kind: "code-quality",
            key: "java:S2068 Login.java",
            title: "Credentials should not be hard-coded in src/auth/Login.java",
            status: "todo",
            priority: "high",
            labels: ["security"],
            url: "https://sonar.acme.test/project/issues?id=web&rules=java%3AS2068&files=src%2Fauth%2FLogin.java",
            updatedAt: "2026-11-20T10:00:00.000Z",
          },
        ],
      );
      assert.deepStrictEqual(
        fake.queries.map(({ statuses, severities, softwareQualities }) => ({
          statuses,
          severities,
          softwareQualities,
        })),
        [
          {
            statuses: ["open", "accepted", "false_positive"],
            severities: ["BLOCKER", "HIGH"],
            softwareQualities: ["SECURITY"],
          },
        ],
      );
      // The listed item reads back by its id, with each issue's place and the rule's guidance.
      const detail = yield* adapter.get(runtime(), listed.items[0]!.ref.itemId);
      assert.include(detail.body, "- line 12: 'password' detected in a-1. (open)");
      assert.include(detail.body, "- line 40: 'password' detected in a-2. (open)");
      assert.include(detail.body, "Rule guidance:\nWhy");
      const unknown = yield* failure(adapter.get(runtime(), "cq-0000" as WorkItemId));
      assert.strictEqual(unknown._tag, "WorkItemNotFound");
    });
  });

  it.effect("accepts with a reason as won't do, and reopening reverses it", () => {
    const fake = fakeBacklog([issue("a-1"), issue("a-2"), issue("a-3", { status: "fixed" })]);
    const adapter = makeAdapter(fake.backlog);
    return Effect.gen(function* () {
      const [item] = (yield* adapter.list(runtime(), { sourceId, limit: 50 })).items;
      const ref = item?.ref ?? assert.fail("No item.");

      const unexplained = yield* failure(
        adapter.setStatus(runtime(), { ref, status: "cancelled", reason: " " }, owner),
      );
      assert.strictEqual(unexplained._tag, "WorkInvalid");
      const byAgent = yield* failure(
        adapter.setStatus(runtime(), { ref, status: "cancelled", reason: "Fixture." }, agent),
      );
      assert.strictEqual(byAgent._tag, "WorkForbidden");
      // Done is SonarQube's to say, whoever asks.
      for (const status of ["done", "in_progress"] as const) {
        const refused = yield* failure(adapter.setStatus(runtime(), { ref, status }, owner));
        assert.strictEqual(refused._tag, "WorkUnsupported");
      }
      assert.deepStrictEqual(fake.writes, []);

      const accepted = yield* adapter.setStatus(
        runtime(),
        { ref, status: "cancelled", reason: "Test fixture." },
        owner,
      );
      assert.strictEqual(accepted.status, "cancelled");
      const reopened = yield* adapter.setStatus(runtime(), { ref, status: "todo" }, owner);
      assert.strictEqual(reopened.status, "todo");
      // Only the open issues were accepted, and only the accepted ones reopened.
      assert.deepStrictEqual(fake.writes, [
        ["accept", "Test fixture.", "a-1", "a-2"],
        ["reopen", "a-1", "a-2"],
      ]);

      const stale = yield* failure(
        adapter.setStatus(
          runtime(),
          { ref, status: "cancelled", reason: "Late.", expectedRevision: accepted.revision },
          owner,
        ),
      );
      assert.strictEqual(stale._tag, "WorkStale");
    });
  });

  it.effect("reads an item done only once an analysis closed every issue", () => {
    const fake = fakeBacklog([issue("a-1"), issue("a-2")]);
    const adapter = makeAdapter(fake.backlog);
    return Effect.gen(function* () {
      const [item] = (yield* adapter.list(runtime(), { sourceId, limit: 50 })).items;
      const itemId = item?.ref.itemId ?? assert.fail("No item.");
      const statusNow = Effect.map(
        adapter.snapshots(runtime(), [itemId]),
        ([read]) => read?.status,
      );

      fake.issues[0] = issue("a-1", { status: "fixed" });
      assert.strictEqual(yield* statusNow, "todo");
      fake.issues[1] = issue("a-2", { status: "fixed" });
      assert.strictEqual(yield* statusNow, "done");
      // SonarQube purges fixed issues after a while; the item stays done.
      fake.issues.length = 0;
      assert.strictEqual(yield* statusNow, "done");
      assert.deepStrictEqual(
        (yield* adapter.list(runtime(), { sourceId, statuses: ["todo"], limit: 50 })).items,
        [],
      );
    });
  });
});

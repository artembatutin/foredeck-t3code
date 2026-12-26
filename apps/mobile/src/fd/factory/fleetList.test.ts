import { mSource as m } from "gt-react-native";
import * as NodeFS from "node:fs";

import {
  type FactoryFleetEnvironment,
  factoryFleet,
  factoryWorkRowStatus,
} from "@t3tools/client-runtime/fd/factory";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type FactoryDelivery, FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { describe, expect, it } from "vite-plus/test";

import {
  mobileFleetCancelTarget,
  mobileFleetRowMenu,
  mobileFleetRows,
  mobileFleetRowTarget,
} from "./fleetList";

const envA = EnvironmentId.make("env-a");
const envB = EnvironmentId.make("env-b");
const projectA = ProjectId.make("project-a");
const projectB = ProjectId.make("project-b");
const sourceId = WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4");

const delivery = (
  id: string,
  createdAt: string,
  overrides: Partial<FactoryDelivery> = {},
): FactoryDelivery => ({
  deliveryId: FactoryDeliveryId.make(id),
  projectId: projectA,
  itemRef: { sourceId, itemId: WorkItemId.make(`item-${id}`) },
  childIds: [],
  status: "running",
  rounds: { fix: 0, review: 0 },
  threads: {},
  receipts: [],
  reviews: [],
  stageRuns: [],
  createdAt,
  updatedAt: createdAt,
  ...overrides,
});

const env = (
  environmentId: EnvironmentId,
  deliveries: ReadonlyArray<FactoryDelivery> | null,
  supported = true,
): FactoryFleetEnvironment => ({ environmentId, supported, deliveries });

const LABELS = {
  projects: [
    { environmentId: envA, id: projectA, title: "Foredeck" },
    { environmentId: envB, id: projectA, title: "Foredeck on B" },
  ],
  environments: [
    { environmentId: envA, environmentLabel: "Laptop" },
    { environmentId: envB, environmentLabel: "Server" },
  ],
};

describe("mobileFleetRows", () => {
  it("says a pull request waiting for its owner in the line its item's card shows", () => {
    const [row] = mobileFleetRows(
      [
        {
          environmentId: envA,
          supported: true,
          deliveries: [
            delivery("ready", "2026-10-26T08:00:00.000Z", {
              status: "pr_open",
              proceeding: false,
              pullRequest: { number: 7, url: "https://github.com/acme/alpha/pull/7" },
            }),
          ],
        },
      ],
      LABELS,
    );
    expect(row).toMatchObject({ line: "PR #7", forYou: true });
  });

  it("says who asks the owner and what, then that a reply answers it, on lines of their own", () => {
    const question = "Which crash reporter should the app use: Sentry or Bugsnag?";
    const [row] = mobileFleetRows(
      [
        env(envA, [
          delivery("asks", "2026-10-26T08:00:00.000Z", {
            status: "blocked",
            blockReason: "owner_decision",
            stage: { name: "author", kind: "agent" },
            askingThreadId: ThreadId.make("thread-author"),
            needsYou: [
              "The author needs your decision to go on:",
              `- ${question}`,
              "- Should the privacy declarations name it?",
              "Reply in the author's thread to answer, or comment on the item and Resume.",
            ].join("\n"),
          }),
        ]),
      ],
      LABELS,
    );
    // The row clamps its line to two lines: the ask is all of it, and the reply line is its own.
    expect(row).toMatchObject({
      line: `The author asks: ${question}`,
      nextStep: "A reply in its thread answers it.",
      forYou: true,
    });
    expect(row?.fleet.action).toBe("answer");
  });

  it("says the pull request's line before why it needs you, in the web row's order", () => {
    const threadId = ThreadId.make("thread-pr");
    const [row] = mobileFleetRows(
      [
        env(envA, [
          delivery("ready", "2026-10-26T08:00:00.000Z", {
            status: "pr_open",
            proceeding: false,
            pullRequest: { number: 7, url: "https://github.com/acme/alpha/pull/7", threadId },
            pendingActions: {
              items: [
                {
                  kind: "command",
                  runClass: "factory",
                  runtimeMode: "approval-required",
                  threadId,
                  projectId: projectA,
                  requestId: "request-1",
                  capability: "live",
                },
              ],
              omitted: 0,
              complete: true,
            },
          }),
        ]),
      ],
      LABELS,
    );
    expect(row).toMatchObject({ line: "PR #7", forYou: true });
  });

  it("lists a running delivery whose thread asks for an approval first, saying so", () => {
    const threadId = ThreadId.make("thread-author");
    const rows = mobileFleetRows(
      [
        env(envA, [
          delivery("plain", "2026-10-27T08:00:00.000Z"),
          delivery("asking", "2026-10-26T08:00:00.000Z", {
            threads: { author: threadId },
            pendingActions: {
              items: [
                {
                  kind: "command",
                  runClass: "factory",
                  runtimeMode: "approval-required",
                  threadId,
                  projectId: projectA,
                  requestId: "request-1",
                  capability: "live",
                },
              ],
              omitted: 0,
              complete: true,
            },
          }),
        ]),
      ],
      LABELS,
    );
    expect(rows.map((row) => [row.key, row.line])).toEqual([
      [`${envA}:asking`, "Provider or session permission"],
      [`${envA}:plain`, undefined],
    ]);
  });

  it("names an item by its source's title, and says what its delivery comes to", () => {
    const [row] = mobileFleetRows(
      [
        {
          environmentId: envA,
          supported: true,
          deliveries: [
            delivery("ready", "2026-10-26T08:00:00.000Z", {
              status: "pr_open",
              proceeding: false,
              source: {
                key: "fd-1",
                title: "Format durations",
                status: "todo",
                statusName: null,
                assignee: null,
              },
            }),
          ],
        },
      ],
      LABELS,
    );
    expect(row).toMatchObject({
      facts: "To do · Unassigned",
      item: "Format durations",
      nextAction: "Ready for your review",
      status: "PR open",
    });
  });

  it("carries the shared slot wait without counting it as needing you or moving the row", () => {
    const rows = mobileFleetRows(
      [
        env(envA, [
          delivery("newer", "2026-10-26T10:00:00.000Z"),
          delivery("waiting", "2026-10-26T09:00:00.000Z", { capacityWait: true }),
          delivery("blocked", "2026-10-26T08:00:00.000Z", { status: "blocked" }),
        ]),
      ],
      LABELS,
    );
    expect(rows.map(({ key, forYou }) => [key, forYou])).toEqual([
      ["env-a:blocked", true],
      ["env-a:newer", false],
      ["env-a:waiting", false],
    ]);
    expect(rows.map(({ line }) => line).slice(1)).toEqual([
      undefined,
      "Waiting for a project assistant slot",
    ]);
  });

  it("lists active deliveries needing you first, with their labels, and leaves terminal ones out", () => {
    const rows = mobileFleetRows(
      [
        env(envA, [
          delivery("running", "2026-10-26T10:00:00.000Z", {
            stage: { name: "author", kind: "agent" },
          }),
          delivery("blocked", "2026-10-26T08:00:00.000Z", {
            status: "blocked",
            stage: { name: "verify", kind: "command" },
            needsYou: "Verify failed twice with the same failure.",
            blockReason: "repeated_failure",
          }),
          delivery("done", "2026-10-26T11:00:00.000Z", { status: "done" }),
          delivery("unknown", "2026-10-26T06:00:00.000Z", { status: "unknown" }),
        ]),
      ],
      LABELS,
      m,
      Date.parse("2026-10-26T11:00:00.000Z"),
    );
    expect(rows.map((row) => row.key)).toEqual(["env-a:blocked", "env-a:running", "env-a:unknown"]);
    expect(rows[0]).toEqual({
      facts: "",
      key: "env-a:blocked",
      project: "Foredeck",
      item: "item-blocked",
      nextAction: undefined,
      status: "Blocked",
      stage: "Verify",
      stages: expect.arrayContaining([
        expect.objectContaining({ label: "Verify", state: "failed" }),
      ]),
      elapsed: "blocked 3h",
      line: "Resume to start again from verify\nVerify failed twice with the same failure.",
      lineIsSummary: false,
      forYou: true,
      nextStep:
        "Resume forgets the repeat and starts again from verify on the branch as it is now with the verify command saved now. It keeps the reviewers and round limits it started with; to use changed ones, cancel it and deliver the item again.",
      target: {
        name: "WorkItem",
        params: {
          environmentId: envA,
          projectId: projectA,
          sourceId,
          itemId: "item-blocked",
        },
      },
      fleet: expect.objectContaining({ key: "env-a:blocked", action: "resume" }),
    });
    expect(rows[1]).toMatchObject({
      status: "Running",
      stage: "Author",
      elapsed: "1h",
      line: undefined,
      forYou: false,
    });
    // A status this build does not know stays listed: the delivery may still be running.
    expect(rows[2]).toMatchObject({ status: "Unknown", stage: undefined, line: undefined });
  });

  it("names a delivery's stage with the same word as its Work row on web", () => {
    const environments = [
      env(envA, [
        delivery("record", "2026-10-26T10:00:00.000Z", {
          stage: { name: "record", kind: "command" },
          stageRuns: [
            {
              stage: "author",
              attempt: 1,
              outcome: "passed",
              startedAt: "2026-10-26T10:00:00.000Z",
            },
            {
              stage: "verify",
              attempt: 1,
              outcome: "passed",
              startedAt: "2026-10-26T10:05:00.000Z",
            },
            {
              stage: "review",
              attempt: 1,
              outcome: "passed",
              startedAt: "2026-10-26T10:10:00.000Z",
            },
            { stage: "record", attempt: 1, outcome: null, startedAt: "2026-10-26T10:15:00.000Z" },
          ],
        }),
      ]),
    ];
    const [row] = mobileFleetRows(environments, LABELS, m, Date.parse("2026-10-26T11:00:00.000Z"));
    const web = factoryWorkRowStatus(factoryFleet(environments), {
      environmentId: envA,
      ref: { sourceId, itemId: WorkItemId.make("item-record") },
    });
    expect(row?.stage).toBe("Review");
    expect(web).toEqual({ word: `Running · ${row?.stage}`, tone: "working" });
  });

  it("orders environments' rows as the shared fleet does and names each environment", () => {
    const rows = mobileFleetRows(
      [
        env(envA, [
          delivery("a-running", "2026-10-26T10:00:00.000Z"),
          delivery("a-cancelled", "2026-10-26T12:00:00.000Z", { status: "cancelled" }),
        ]),
        env(envB, [
          delivery("b-waiting", "2026-10-26T09:00:00.000Z", {
            status: "waiting",
            stage: { name: "approve_plan", kind: "gate" },
          }),
          delivery("b-pr", "2026-10-26T07:00:00.000Z", {
            status: "pr_open",
            projectId: projectB,
            stage: { name: "pr", kind: "pr" },
          }),
        ]),
      ],
      LABELS,
    );
    expect(
      rows.map(({ key, project, status, stage, line }) => ({
        key,
        project,
        status,
        stage,
        line,
      })),
    ).toEqual([
      {
        key: "env-b:b-waiting",
        project: "Foredeck on B · Server",
        status: "Waiting for you",
        stage: "Plan approval",
        // The server sent no reason, so the shared fallback stands.
        line: "Factory is waiting for your decision.",
      },
      {
        // Its pull request waits for the owner's review, so it lists with the owner's moves.
        key: "env-b:b-pr",
        // A project this device has not loaded is named by its id.
        project: "project-b · Server",
        status: "PR open",
        stage: "Pull request",
        line: undefined,
      },
      {
        key: "env-a:a-running",
        project: "Foredeck · Laptop",
        status: "Running",
        stage: undefined,
        line: undefined,
      },
    ]);
  });

  it("carries a delivery across several repositories' pull requests in the shared line", () => {
    const pullRequest = (name: string, number: number, outcome?: "merged") => ({
      number,
      url: `https://github.com/acme/${name}/pull/${number}`,
      ...(outcome === undefined ? {} : { outcome }),
    });
    const repository = (path: string, pr: ReturnType<typeof pullRequest>) => ({
      path,
      name: path,
      submodule: false,
      baseBranch: "main",
      changed: true,
      pullRequest: pr,
    });
    const [several, single] = mobileFleetRows(
      [
        env(envA, [
          // Half merged: shared merged, then api did not, so web was not tried.
          delivery("several", "2026-10-26T10:00:00.000Z", {
            status: "blocked",
            blockReason: "effect_failed",
            pullRequest: pullRequest("api", 2),
            repositories: [
              repository("web", pullRequest("web", 3)),
              repository("api", pullRequest("api", 2)),
              repository("shared", pullRequest("shared", 1, "merged")),
            ],
          }),
          delivery("single", "2026-10-26T09:00:00.000Z", {
            status: "pr_open",
            pullRequest: pullRequest("app", 4),
          }),
        ]),
      ],
      LABELS,
    );
    expect(several?.repositories).toBe("api, web open · 1 of 3 merged");
    expect(single?.repositories).toBeUndefined();
    expect([several?.lineIsSummary, single?.lineIsSummary]).toEqual([false, false]);

    // Ready for its owner, the row's own line already reads as all of them: said once.
    const [ready] = mobileFleetRows(
      [
        env(envA, [
          delivery("ready", "2026-10-26T10:00:00.000Z", {
            status: "pr_open",
            proceeding: false,
            pullRequest: pullRequest("api", 2),
            repositories: [
              repository("web", pullRequest("web", 3)),
              repository("api", pullRequest("api", 2)),
            ],
          }),
        ]),
      ],
      LABELS,
    );
    expect(ready?.line).toBe("api, web open · 0 of 2 merged");
    expect(ready?.repositories).toBeUndefined();
    expect(ready?.lineIsSummary).toBe(true);
  });

  it("names no environment when only one serves Factory", () => {
    const rows = mobileFleetRows(
      [
        env(envA, [delivery("d1", "2026-10-26T10:00:00.000Z")]),
        env(envB, [delivery("d2", "2026-10-26T10:00:00.000Z")], false),
      ],
      LABELS,
    );
    expect(rows.map(({ key, project }) => ({ key, project }))).toEqual([
      { key: "env-a:d1", project: "Foredeck" },
    ]);
  });
});

describe("mobileFleetRowTarget", () => {
  it("opens the Work item screen of the delivery's environment, project, source and item", () => {
    expect(
      mobileFleetRowTarget({
        environmentId: envB,
        projectId: projectB,
        itemRef: { sourceId, itemId: WorkItemId.make("fd-7k3qa2") },
      }),
    ).toEqual({
      name: "WorkItem",
      params: {
        environmentId: "env-b",
        projectId: "project-b",
        sourceId: "6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4",
        itemId: "fd-7k3qa2",
      },
    });
  });
});

describe("mobileFleetRowMenu", () => {
  const ALL = { stop: true, cancel: true, reject: true, runOnModel: true };
  const rowOf = (overrides: Partial<FactoryDelivery>) =>
    mobileFleetRows(
      [env(envA, [delivery("one", "2026-12-12T08:00:00.000Z", overrides)])],
      LABELS,
    )[0]!.fleet;

  it("offers a running delivery's Stop and Cancel around Open item, as web's menu orders them", () => {
    expect(mobileFleetRowMenu(rowOf({}), ALL)).toEqual(["stop", "openItem", "cancel"]);
  });

  it("offers a blocked delivery no Stop, its Resume being the row's button", () => {
    expect(mobileFleetRowMenu(rowOf({ status: "blocked" }), ALL)).toEqual(["openItem", "cancel"]);
  });

  it("offers Run on another model while its stage waits for a usage limit, and only then", () => {
    const limitWait = { resetAt: "2026-12-12T10:00:00.000Z", instanceId: "claude", model: "m1" };
    expect(mobileFleetRowMenu(rowOf({ limitWait }), ALL)).toEqual([
      "stop",
      "runOnModel",
      "openItem",
      "cancel",
    ]);
    expect(mobileFleetRowMenu(rowOf({ limitWait }), { ...ALL, runOnModel: false })).toEqual([
      "stop",
      "openItem",
      "cancel",
    ]);
  });

  it("adds the pull request and author thread once they exist", () => {
    const row = rowOf({
      pullRequest: { number: 7, url: "https://github.com/a/b/pull/7" },
      threads: { author: ThreadId.make("thread-author") },
    });
    expect(mobileFleetRowMenu(row, ALL)).toEqual([
      "stop",
      "openPullRequest",
      "openThread",
      "openItem",
      "cancel",
    ]);
  });

  it("leaves out what this device may not do", () => {
    expect(
      mobileFleetRowMenu(rowOf({}), {
        stop: false,
        cancel: false,
        reject: true,
        runOnModel: false,
      }),
    ).toEqual(["openItem"]);
  });

  it("leaves Cancel to Reject for a plan waiting at its gate, as the item's panel does", () => {
    const waiting = rowOf({ status: "waiting" });
    expect(mobileFleetRowMenu(waiting, ALL)).toEqual(["openItem"]);
    expect(mobileFleetRowMenu(waiting, { ...ALL, reject: false })).toEqual(["openItem", "cancel"]);
  });

  it("offers a delivery this build cannot read nothing but its links", () => {
    expect(mobileFleetRowMenu(rowOf({ status: "unknown" }), ALL)).toEqual(["openItem"]);
  });
});

describe("mobileFleetCancelTarget", () => {
  const rowOf = (overrides: Partial<FactoryDelivery>) =>
    mobileFleetRows(
      [env(envA, [delivery("one", "2026-12-12T08:00:00.000Z", overrides)])],
      LABELS,
    )[0]!.fleet;
  const openedFor = { deliveryId: FactoryDeliveryId.make("one"), family: "single" as const };

  it("cancels the delivery the confirmation opened for while it still can be", () => {
    expect(mobileFleetCancelTarget(rowOf({}), openedFor)).toBe("one");
  });

  it("cancels nothing once the row shows another delivery, another family, or no Cancel", () => {
    expect(
      mobileFleetCancelTarget(rowOf({}), { ...openedFor, deliveryId: FactoryDeliveryId.make("x") }),
    ).toBeNull();
    expect(
      mobileFleetCancelTarget(rowOf({ childIds: [FactoryDeliveryId.make("child")] }), openedFor),
    ).toBeNull();
    expect(mobileFleetCancelTarget(rowOf({ status: "unknown" }), openedFor)).toBeNull();
  });
});

describe("Work's independence", () => {
  it("has no mobile Work file importing Factory", () => {
    const directory = new URL("../work-management/", import.meta.url);
    const importers = NodeFS.readdirSync(directory)
      .filter((name) => /\.tsx?$/.test(name))
      .filter((name) =>
        /from\s+["'][^"']*\bfactory\b[^"']*["']|import\(\s*["'][^"']*\bfactory\b/.test(
          NodeFS.readFileSync(new URL(name, directory), "utf8"),
        ),
      );
    expect(importers).toEqual([]);
  });
});

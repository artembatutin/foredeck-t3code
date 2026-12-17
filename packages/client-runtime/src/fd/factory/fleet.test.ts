import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import {
  FACTORY_AUTOPILOT_LABEL,
  type FactoryDelivery,
  FactoryDeliveryId,
  type FactoryPendingAction,
  FactoryProjectSettings,
} from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";

import {
  factoryCancelledDeliveryNote,
  factoryFinished,
  factoryFinishedRows,
  factoryFinishedSince,
  factoryMinutesLabel,
  factoryFleet,
  type FactoryFleetEnvironment,
  factoryFleetGroups,
  factoryFleetRowAction,
  factoryNeedsYouCount,
  factorySummaryParts,
  factoryThreadStatus,
  factoryWorkListGroupHint,
  factoryWorkRowLine,
  factoryWorkRowSignal,
  factoryWorkRowStatus,
} from "./fleet.ts";
import { factoryFleetRowLine, factoryFleetRowMeta, factoryFleetRowStage } from "./fleetRow.ts";
import { mFallback } from "gt-i18n";

const decodeSettings = Schema.decodeSync(FactoryProjectSettings);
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

const keys = (environments: ReadonlyArray<FactoryFleetEnvironment>) =>
  factoryFleet(environments).map((row) => row.key);

describe("factoryFleet", () => {
  it("gives a delivery across several repositories one line for all its pull requests, and lists them", () => {
    const author = ThreadId.make("thread-author");
    const pr = (name: string, number: number, outcome?: "merged") => ({
      number,
      url: `https://github.com/acme/${name}/pull/${number}`,
      threadId: author,
      ...(outcome === undefined ? {} : { outcome }),
    });
    const repository = (path: string, pullRequest: ReturnType<typeof pr>) => ({
      path,
      name: path,
      submodule: false,
      baseBranch: "main",
      changed: true,
      pullRequest,
    });
    const [several, one] = factoryFleet([
      env(envA, [
        delivery("several", "2026-10-26T10:00:00.000Z", {
          status: "pr_open",
          proceeding: false,
          pullRequest: pr("web", 8),
          repositories: [
            repository("api", pr("api", 3, "merged")),
            repository("web", pr("web", 8)),
          ],
        }),
        delivery("one", "2026-10-26T09:00:00.000Z", {
          status: "pr_open",
          proceeding: false,
          pullRequest: pr("web", 9),
        }),
      ]),
    ]);
    expect(several?.pullRequestLine).toBe("web open · 1 of 2 merged");
    expect(several?.repositories.map(({ key, state }) => [key, state])).toEqual([
      ["api", "merged"],
      ["web", "open"],
    ]);
    expect(one?.pullRequestLine).toBe("PR #9");
    expect(one?.repositories.map(({ key, state }) => [key, state])).toEqual([["", "open"]]);
  });

  it("marks a delivery across several repositories, whose pull requests Factory merges together", () => {
    const rows = factoryFleet([
      env(envA, [
        delivery("one", "2026-10-26T10:00:00.000Z", { status: "pr_open" }),
        delivery("several", "2026-10-26T09:00:00.000Z", {
          status: "pr_open",
          repositories: [
            { path: "api", name: "api", submodule: false, baseBranch: "main", changed: true },
            { path: "web", name: "web", submodule: false, baseBranch: "main", changed: true },
          ],
        }),
      ]),
    ]);
    expect(
      rows.map(({ deliveryId, severalRepositories }) => [deliveryId, severalRepositories]),
    ).toEqual([
      ["one", false],
      ["several", true],
    ]);
  });

  it("lists active deliveries of both environments, needing you first, each group newest first", () => {
    const rows = factoryFleet([
      env(envA, [
        delivery("a-new", "2026-10-26T10:00:00.000Z", { stage: { name: "author", kind: "agent" } }),
        delivery("a-blocked", "2026-10-26T08:00:00.000Z", {
          status: "blocked",
          needsYou: "Verify failed twice with the same failure.",
          blockReason: "repeated_failure",
        }),
        delivery("a-done", "2026-10-26T11:00:00.000Z", { status: "done" }),
      ]),
      env(envB, [
        delivery("b-waiting", "2026-10-26T09:00:00.000Z", {
          status: "waiting",
          projectId: projectB,
          stage: { name: "approve_plan", kind: "gate" },
        }),
        delivery("b-pr", "2026-10-26T07:00:00.000Z", { status: "pr_open" }),
        delivery("b-cancelled", "2026-10-26T12:00:00.000Z", { status: "cancelled" }),
      ]),
    ]);
    expect(rows.map((row) => row.key)).toEqual([
      "env-b:b-waiting",
      "env-a:a-blocked",
      "env-b:b-pr",
      "env-a:a-new",
    ]);
    expect(rows[0]).toEqual({
      key: "env-b:b-waiting",
      environmentId: envB,
      deliveryId: "b-waiting",
      projectId: projectB,
      itemRef: { sourceId, itemId: "item-b-waiting" },
      // No source was read, so its id stands in for its title.
      title: "item-b-waiting",
      itemKey: undefined,
      nextAction: {
        title: "Waiting for your decision",
        detail: "Factory is waiting for your decision.",
        forYou: true,
        readyForReview: false,
      },
      facts: [
        { key: "source", label: "Work status", value: "Not available" },
        { key: "assignee", label: "Human assignee", value: "Not available" },
        { key: "delivery", label: "Factory delivery", value: "Waiting for you · Plan approval" },
      ],
      status: "Waiting for you",
      presentation: { word: "Waiting for you", tone: "yours", yours: true },
      deliveryStatus: "waiting",
      stage: "Plan approval",
      stages: [
        { key: "plan", label: "Plan", state: "done", note: undefined },
        { key: "approve_plan", label: "Plan approval", state: "current", note: undefined },
        { key: "author", label: "Author", state: "pending", note: undefined },
        { key: "verify", label: "Verify", state: "pending", note: undefined },
        { key: "review", label: "Review", state: "pending", note: undefined },
        { key: "pr", label: "Pull request", state: "pending", note: undefined },
        { key: "merge", label: "Merge", state: "pending", note: undefined },
      ],
      stageStartedAt: undefined,
      // The server sent no reason, so the shared fallback stands.
      needsYou: "Factory is waiting for your decision.",
      branch: undefined,
      severalRepositories: false,
      // One repository, whose pull request is not open yet.
      repositories: [
        {
          key: "",
          name: null,
          path: null,
          pullRequest: null,
          state: "not_opened",
          branch: undefined,
        },
      ],
      threadIds: [],
      startedAt: "2026-10-26T09:00:00.000Z",
      updatedAt: "2026-10-26T09:00:00.000Z",
      readOnly: false,
      action: "review_plan",
      controls: { stop: false, resume: false, cancel: true },
      family: "single",
    });
    expect(rows[1]!.needsYou).toBe("Verify failed twice with the same failure.");
    expect(rows[1]!.nextAction.step).toBe(
      "Resume forgets the repeat and starts again from verify on the branch as it is now with the verify command saved now. It keeps the reviewers and round limits it started with; to use changed ones, cancel it and deliver the item again.",
    );
    expect(rows[2]).toMatchObject({
      status: "PR open",
      presentation: { tone: "yours", yours: true },
      needsYou: undefined,
    });
    expect(rows[3]).toMatchObject({ status: "Running", stage: "Author", needsYou: undefined });
    expect(rows.map((row) => row.controls)).toEqual([
      { stop: false, resume: false, cancel: true },
      { stop: false, resume: true, cancel: true },
      { stop: false, resume: false, cancel: true },
      { stop: true, resume: false, cancel: true },
    ]);
  });

  it("names an item by what its source says, beside what its delivery says", () => {
    const [row] = factoryFleet([
      env(envA, [
        delivery("a", "2026-10-26T10:00:00.000Z", {
          status: "pr_open",
          proceeding: false,
          pullRequest: { number: 7, url: "https://github.com/acme/alpha/pull/7" },
          queuePriority: 2,
          source: {
            key: "#7",
            title: "Format durations",
            status: "todo",
            statusName: null,
            assignee: "Sam",
          },
        }),
      ]),
    ]);
    expect(row?.title).toBe("Format durations");
    expect(row?.itemKey).toBe("#7");
    expect(row?.startedAt).toBe("2026-10-26T10:00:00.000Z");
    expect(row?.nextAction.title).toBe("Ready for your review");
    expect(Object.fromEntries(row!.facts.map((fact) => [fact.label, fact.value]))).toEqual({
      "Work status": "To do",
      "Queue priority": "P2",
      "Human assignee": "Sam",
      "Factory delivery": "PR open",
    });

    const [unread] = factoryFleet([
      env(envA, [
        delivery("b", "2026-10-26T11:00:00.000Z", { updatedAt: "2026-10-26T12:30:00.000Z" }),
      ]),
    ]);
    expect(unread?.title).toBe("item-b");
    expect(unread).toHaveProperty("itemKey", undefined);
    expect(unread).toHaveProperty("item", undefined);
    expect(unread?.startedAt).toBe("2026-10-26T11:00:00.000Z");
  });

  it("gives a pull request waiting for its owner the one line its item's card shows", () => {
    const opened = { number: 7, url: "https://github.com/acme/alpha/pull/7" };
    const [ready, following] = factoryFleet([
      env(envA, [
        delivery("a", "2026-10-26T10:00:00.000Z", {
          status: "pr_open",
          proceeding: false,
          pullRequest: opened,
          receipts: [
            {
              headSha: "0".repeat(40),
              tree: "0".repeat(40),
              startedAt: "2026-10-26T10:05:00.000Z",
              finishedAt: "2026-10-26T10:06:00.000Z",
              code: 0,
              timedOut: false,
              durationMs: 60_000,
            },
          ],
        }),
        delivery("b", "2026-10-26T09:00:00.000Z", {
          status: "pr_open",
          proceeding: true,
          pullRequest: { ...opened, number: 8 },
        }),
      ]),
    ]);
    expect(ready?.pullRequestLine).toBe("PR #7 · verify passed");
    expect(following?.pullRequestLine).toBeUndefined();
  });

  it("hands its row the Work item as a Work row reads it, under the delivery's own ref", () => {
    const item = {
      kind: "markdown",
      key: "fd-aaaaaa",
      title: "Format durations",
      status: "in_progress",
      nativeStatus: null,
      priority: "high",
      labels: [FACTORY_AUTOPILOT_LABEL],
      assignee: { id: "sam", label: "Sam" },
      updatedAt: "2026-10-26T09:00:00.000Z",
      revision: "r3",
      invalid: null,
    } as const;
    const ref = { sourceId, itemId: WorkItemId.make("item-a") };
    const [row] = factoryFleet([env(envA, [delivery("a", "2026-10-26T10:00:00.000Z", { item })])]);
    expect(row?.item).toEqual({
      ...item,
      ref,
      blocked: false,
      parent: null,
      blockedBy: [],
      url: null,
    });
    const [finished] = factoryFinishedRows(
      [
        {
          environmentId: envA,
          deliveries: [
            {
              deliveryId: FactoryDeliveryId.make("delivery-a"),
              projectId: projectA,
              itemRef: ref,
              item,
              status: "done",
              startedAt: "2026-10-26T10:00:00.000Z",
              endedAt: "2026-10-26T11:00:00.000Z",
              stage: "follow_through",
            },
          ],
        },
      ],
      Date.parse("2026-10-26T12:00:00.000Z"),
    );
    expect(finished?.item).toEqual(row?.item);
  });

  it("orders ties the same whatever the input order", () => {
    const at = "2026-10-26T10:00:00.000Z";
    const first = [
      env(envA, [
        delivery("d1", at),
        delivery("d2", at),
        delivery("d3", at, { status: "blocked" }),
      ]),
      env(envB, [delivery("d1", at), delivery("d3", at, { status: "blocked" })]),
    ];
    const reversed = first
      .map((entry) => env(entry.environmentId, (entry.deliveries ?? []).toReversed()))
      .toReversed();
    const expected = ["env-a:d3", "env-b:d3", "env-a:d2", "env-a:d1", "env-b:d1"];
    expect(keys(first)).toEqual(expected);
    expect(keys(reversed)).toEqual(expected);
  });

  it("shows a slot wait on its row, without counting it as needing you or moving the row", () => {
    const deliveries = [
      delivery("newest", "2026-10-26T10:00:00.000Z"),
      delivery("waiting-for-a-slot", "2026-10-26T09:00:00.000Z", { capacityWait: true }),
      delivery("blocked", "2026-10-26T08:00:00.000Z", { status: "blocked" }),
      delivery("oldest", "2026-10-26T07:00:00.000Z"),
    ];
    const rows = factoryFleet([env(envA, deliveries)]);
    expect(rows.map((row) => row.deliveryId)).toEqual([
      "blocked",
      "newest",
      "waiting-for-a-slot",
      "oldest",
    ]);
    expect(rows[2]).toMatchObject({
      capacityNote: "Waiting for a project assistant slot",
      needsYou: undefined,
      status: "Waiting for a slot",
      presentation: { word: "Waiting for a slot", tone: "idle", yours: false },
    });
    expect(rows[2]?.facts.find((fact) => fact.key === "delivery")?.value).toBe(
      "Waiting for a slot",
    );
    expect(factoryNeedsYouCount(rows)).toBe(1);
    expect(rows.filter((row) => row.capacityNote !== undefined)).toHaveLength(1);
    // The same fleet without the wait lists the same rows in the same order.
    const without = deliveries.map((entry) => ({ ...entry, capacityWait: false }));
    expect(factoryFleet([env(envA, without)]).map((row) => row.key)).toEqual(
      rows.map((row) => row.key),
    );
  });

  it("keeps a delivery with an unknown status or stage listed, read-only", () => {
    const rows = factoryFleet([
      env(envA, [
        delivery("unknown-status", "2026-10-26T10:00:00.000Z", { status: "unknown" }),
        delivery("unknown-stage", "2026-10-26T09:00:00.000Z", {
          stage: { name: "unknown", kind: "unknown" },
        }),
        delivery("unstarted", "2026-10-26T08:00:00.000Z", { status: "queued" }),
      ]),
    ]);
    expect(rows).toMatchObject([
      { key: "env-a:unknown-status", status: "Unknown", needsYou: undefined, readOnly: true },
      { key: "env-a:unknown-stage", stage: "Unknown stage", readOnly: true },
      { key: "env-a:unstarted", status: "Queued", stage: undefined, readOnly: false },
    ]);
  });

  it("adds nothing for an environment without Factory or before its deliveries load", () => {
    const listed = [delivery("d1", "2026-10-26T10:00:00.000Z", { status: "blocked" })];
    expect(keys([env(envA, listed, false), env(envB, null)])).toEqual([]);
    expect(keys([env(envA, listed, false), env(envB, listed)])).toEqual(["env-b:d1"]);
  });
});

describe("factoryFleetGroups", () => {
  it("heads two blocked deliveries as needing you, longest wait first, and three running ones newest first", () => {
    const blocked = (id: string, createdAt: string, updatedAt: string) =>
      delivery(id, createdAt, {
        status: "blocked",
        needsYou: "Verify failed.",
        blockReason: "repeated_failure",
        updatedAt,
      });
    const { needsYou, running } = factoryFleetGroups(
      factoryFleet([
        env(envA, [
          // Started last but blocked most recently: waits the shorter time.
          blocked("blocked-recent", "2026-12-10T12:00:00.000Z", "2026-12-10T20:00:00.000Z"),
          delivery("run-middle", "2026-12-11T09:40:00.000Z", {
            stage: { name: "author", kind: "agent" },
          }),
        ]),
        env(envB, [
          delivery("run-newest", "2026-12-11T09:55:00.000Z", { projectId: projectB }),
          blocked("blocked-oldest", "2026-12-09T06:00:00.000Z", "2026-12-10T08:00:00.000Z"),
          delivery("run-oldest", "2026-12-11T09:30:00.000Z"),
        ]),
      ]),
    );
    expect(needsYou.map((row) => row.key)).toEqual([
      "env-b:blocked-oldest",
      "env-a:blocked-recent",
    ]);
    expect(running.map((row) => row.key)).toEqual([
      "env-b:run-newest",
      "env-a:run-middle",
      "env-b:run-oldest",
    ]);
  });

  it("leaves a group empty when nothing belongs in it, and orders ties by key", () => {
    const rows = factoryFleet([
      env(envB, [delivery("b", "2026-12-11T09:00:00.000Z")]),
      env(envA, [delivery("a", "2026-12-11T09:00:00.000Z")]),
    ]);
    const groups = factoryFleetGroups(rows);
    expect(groups.needsYou).toEqual([]);
    expect(groups.running.map((row) => row.key)).toEqual(["env-a:a", "env-b:b"]);
    expect(factoryFleetGroups([...rows].reverse()).running.map((row) => row.key)).toEqual([
      "env-a:a",
      "env-b:b",
    ]);
  });
});

describe("a Factory view row's stage", () => {
  it("names follow-through by the strip's Merge step", () => {
    const [row] = factoryFleet([
      env(envA, [
        delivery("follow", "2026-10-26T10:00:00.000Z", {
          stage: { name: "follow_through", kind: "agent" },
          stageRuns: [
            { stage: "pr", attempt: 1, outcome: "passed", startedAt: "2026-10-26T10:00:00.000Z" },
            {
              stage: "follow_through",
              attempt: 1,
              outcome: null,
              startedAt: "2026-10-26T10:05:00.000Z",
            },
          ],
        }),
      ]),
    ]);
    expect(row?.stage).toBe("Merge");
    expect(row === undefined ? undefined : factoryFleetRowStage(row)).toBe("Merge");
  });

  it("names an open pull request by the strip's Merge step, in its row and facts", () => {
    const [row] = factoryFleet([
      env(envA, [
        delivery("open", "2026-10-26T10:00:00.000Z", {
          status: "pr_open",
          proceeding: false,
          stage: { name: "pr", kind: "pr" },
          pullRequest: { number: 7, url: "https://example.test/pull/7" },
        }),
      ]),
    ]);
    expect(row?.stage).toBe("Merge");
    expect(row?.facts.find((fact) => fact.key === "delivery")?.value).toBe("PR open · Merge");
  });
});

describe("factoryWorkRowSignal", () => {
  const item = (id: string) => ({ sourceId, itemId: WorkItemId.make(`item-${id}`) });
  const rows = factoryFleet([
    env(envA, [
      delivery("running", "2026-10-26T10:00:00.000Z"),
      delivery("blocked", "2026-10-26T09:00:00.000Z", { status: "blocked" }),
      delivery("review", "2026-10-26T08:00:00.000Z", { status: "pr_open", proceeding: false }),
      delivery("old", "2026-10-26T07:00:00.000Z", {
        status: "running",
        itemRef: item("again"),
      }),
      delivery("new", "2026-10-26T11:00:00.000Z", { status: "waiting", itemRef: item("again") }),
    ]),
    env(envB, [delivery("running", "2026-10-26T10:00:00.000Z", { status: "stopped" })]),
  ]);
  const signal = (environmentId: EnvironmentId, id: string) =>
    factoryWorkRowSignal(rows, { environmentId, ref: item(id) });

  it("names the status word of a delivery whose move is the owner's, and nothing for one that moves on", () => {
    expect(signal(envA, "blocked")).toBe("Blocked");
    expect(signal(envA, "review")).toBe("PR open");
    expect(signal(envA, "again")).toBe("Waiting for you");
    expect(signal(envA, "running")).toBeNull();
    expect(signal(envA, "none")).toBeNull();
  });

  it("reads only the item's own environment", () => {
    expect(signal(envB, "running")).toBe("Stopped");
    expect(signal(envB, "blocked")).toBeNull();
  });
});

describe("factoryWorkRowStatus", () => {
  const item = (id: string) => ({ sourceId, itemId: WorkItemId.make(`item-${id}`) });
  const rows = factoryFleet([
    env(envA, [
      delivery("running", "2026-10-26T10:00:00.000Z", {
        stage: { name: "author", kind: "agent" },
      }),
      delivery("starting", "2026-10-26T09:30:00.000Z"),
      delivery("review", "2026-10-26T08:00:00.000Z", {
        status: "pr_open",
        proceeding: false,
        stage: { name: "pr", kind: "pr" },
      }),
    ]),
  ]);
  const automatic = decodeSettings({ pipeline: { start: "automatic" } });
  const queue = (labels: ReadonlyArray<string>) => ({
    item: { status: "todo" as const, labels },
    settings: automatic,
  });
  const status = (id: string, labels?: ReadonlyArray<string>) =>
    factoryWorkRowStatus(rows, {
      environmentId: envA,
      ref: item(id),
      ...(labels === undefined ? {} : { queue: queue(labels) }),
    });

  it("names a running delivery's stage after its word, in the working tone", () => {
    expect(status("running")).toEqual({ word: "Running · Author", tone: "working" });
    expect(status("starting")).toEqual({ word: "Running", tone: "working" });
  });

  it("names a delivery ready for review as the owner's move, as before", () => {
    expect(status("review")).toEqual({ word: "PR open", tone: "yours" });
  });

  it("reads a queued item with no delivery in progress as Queued, and a delivery over its label", () => {
    expect(status("waiting", [FACTORY_AUTOPILOT_LABEL])).toEqual({ word: "Queued", tone: "idle" });
    expect(status("running", [FACTORY_AUTOPILOT_LABEL])).toEqual({
      word: "Running · Author",
      tone: "working",
    });
  });

  it("leaves out what the group header the row sits under already says", () => {
    const blocked = factoryFleet([
      env(envA, [
        delivery("blocked", "2026-10-26T07:00:00.000Z", {
          status: "blocked",
          needsYou: "Tests fail on main.",
          stage: { name: "author", kind: "agent" },
        }),
        delivery("running", "2026-10-26T10:00:00.000Z", {
          stage: { name: "author", kind: "agent" },
        }),
        delivery("starting", "2026-10-26T09:30:00.000Z"),
        delivery("review", "2026-10-26T08:00:00.000Z", {
          status: "pr_open",
          proceeding: false,
          stage: { name: "pr", kind: "pr" },
        }),
      ]),
    ]);
    const under = (
      id: string,
      group: "needs-you" | "in-progress" | "queued",
      labels?: ReadonlyArray<string>,
    ) =>
      factoryWorkRowStatus(blocked, {
        environmentId: envA,
        ref: item(id),
        group,
        ...(labels === undefined ? {} : { queue: queue(labels) }),
      });
    expect(under("waiting", "queued", [FACTORY_AUTOPILOT_LABEL])).toBe("header");
    // Under Needs you a blocked row still says its state, not the tracker's.
    expect(under("blocked", "needs-you")).toEqual({ word: "Blocked", tone: "yours" });
    expect(under("running", "in-progress")).toEqual({ word: "Author", tone: "working" });
    expect(under("starting", "in-progress")).toBe("header");
    // A badge that says more than its header keeps it.
    expect(under("review", "needs-you")).toEqual({ word: "PR open", tone: "yours" });
    // A flat list has no header, so the badge says it all.
    expect(factoryWorkRowStatus(blocked, { environmentId: envA, ref: item("blocked") })).toEqual({
      word: "Blocked",
      tone: "yours",
    });
  });

  it("says Needs you for a blocked delivery that names the owner's ask, else Blocked", () => {
    const blocked = factoryFleet([
      env(envA, [
        delivery("asks", "2026-10-26T07:00:00.000Z", {
          status: "blocked",
          blockReason: "owner_decision",
          needsYou:
            "The reviewer needs your decision to go on:\n- Criterion 1 (The workflow runs on push (main only)): Enable GitHub Actions on the repository\nAnswer in a comment on the item, then Resume.",
        }),
        delivery("stopped", "2026-10-26T06:00:00.000Z", {
          status: "blocked",
          blockReason: "repeated_failure",
          needsYou: "The review blocked on the same findings after a repair.",
        }),
      ]),
    ]);
    const under = (id: string) =>
      factoryWorkRowStatus(blocked, { environmentId: envA, ref: item(id), group: "needs-you" });
    expect(under("asks")).toEqual({ word: "Needs you", tone: "yours" });
    expect(under("stopped")).toEqual({ word: "Blocked", tone: "yours" });
    expect(factoryWorkRowSignal(blocked, { environmentId: envA, ref: item("asks") })).toBe(
      "Needs you",
    );
  });

  it("names a running stage by its strip's step, as the item's card does", () => {
    const recording = factoryFleet([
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
    ]);
    expect(factoryWorkRowStatus(recording, { environmentId: envA, ref: item("record") })).toEqual({
      word: "Running · Review",
      tone: "working",
    });
    expect(recording[0]?.facts.find((fact) => fact.key === "delivery")?.value).toBe(
      "Running · Review",
    );
  });

  it("says nothing of an item neither delivered nor queued", () => {
    expect(status("none")).toBeNull();
    expect(status("none", ["backend"])).toBeNull();
    expect(
      factoryWorkRowStatus(rows, {
        environmentId: envB,
        ref: item("running"),
        queue: { ...queue([FACTORY_AUTOPILOT_LABEL]), settings: undefined },
      }),
    ).toBeNull();
  });
});

describe("factoryWorkListGroupHint", () => {
  const item = (id: string) => ({ sourceId, itemId: WorkItemId.make(`item-${id}`) });
  const rows = factoryFleet([
    env(envA, [
      delivery("running", "2026-10-26T10:00:00.000Z"),
      delivery("review", "2026-10-26T08:00:00.000Z", { status: "pr_open", proceeding: false }),
    ]),
  ]);
  const automatic = decodeSettings({ pipeline: { start: "automatic" } });
  const hint = (id: string, labels?: ReadonlyArray<string>) =>
    factoryWorkListGroupHint(rows, {
      environmentId: envA,
      ref: item(id),
      ...(labels === undefined
        ? {}
        : { queue: { item: { status: "todo" as const, labels }, settings: automatic } }),
    });

  it("reads a delivery waiting on its owner as theirs and a running one as working", () => {
    expect(hint("review")).toBe("yours");
    expect(hint("running")).toBe("working");
    expect(hint("running", [FACTORY_AUTOPILOT_LABEL])).toBe("working");
  });

  it("reads a queued item as queued, and says nothing of one neither delivered nor queued", () => {
    expect(hint("waiting", [FACTORY_AUTOPILOT_LABEL])).toBe("queued");
    expect(hint("none")).toBeNull();
    expect(hint("none", ["backend"])).toBeNull();
    expect(
      factoryWorkListGroupHint(rows, {
        environmentId: envB,
        ref: item("review"),
      }),
    ).toBeNull();
  });
});

describe("factoryThreadStatus", () => {
  const thread = (id: string) => ThreadId.make(id);
  const rows = factoryFleet([
    env(envA, [
      delivery("blocked", "2026-10-26T09:00:00.000Z", {
        status: "blocked",
        stage: { name: "verify", kind: "command" },
        threads: {
          planner: thread("blocked-planner"),
          author: thread("blocked-author"),
          reviewer: thread("blocked-reviewer"),
        },
      }),
      delivery("review", "2026-10-26T08:00:00.000Z", {
        status: "pr_open",
        proceeding: false,
        threads: { author: thread("review-author") },
        pullRequest: {
          number: 7,
          url: "https://github.com/acme/alpha/pull/7",
          threadId: thread("review-pr"),
        },
      }),
      delivery("running", "2026-10-26T10:00:00.000Z", {
        stage: { name: "review", kind: "agent" },
        threads: { author: thread("running-author"), reviewer: thread("running-reviewer") },
      }),
      delivery("starting", "2026-10-26T10:30:00.000Z", {
        threads: { author: thread("starting-author") },
      }),
      delivery("done", "2026-10-26T11:00:00.000Z", {
        status: "done",
        stage: { name: "pr", kind: "pr" },
        threads: { author: thread("done-author") },
      }),
    ]),
    env(envB, [delivery("other", "2026-10-26T10:00:00.000Z", { status: "running" })]),
  ]);
  const status = (environmentId: EnvironmentId, id: string) =>
    factoryThreadStatus(rows, { environmentId, threadId: thread(id) });
  const yours = (word: string) => ({ word, tone: "yours" });

  it("names the delivery's status word on each of its threads while it is the owner's move", () => {
    expect(status(envA, "blocked-planner")).toEqual(yours("Blocked"));
    expect(status(envA, "blocked-author")).toEqual(yours("Blocked"));
    expect(status(envA, "blocked-reviewer")).toEqual(yours("Blocked"));
    expect(status(envA, "review-author")).toEqual(yours("PR open"));
    expect(status(envA, "review-pr")).toEqual(yours("PR open"));
  });

  it("names a running delivery's stage on its author's thread, in the neutral tone", () => {
    expect(status(envA, "running-author")).toEqual({ word: "Review", tone: "idle" });
  });

  it("is null for a running delivery's other threads, and before its first stage", () => {
    expect(status(envA, "running-reviewer")).toBeNull();
    expect(status(envA, "starting-author")).toBeNull();
  });

  it("is null once the delivery is done, and for a thread no delivery lists", () => {
    expect(status(envA, "done-author")).toBeNull();
    expect(status(envA, "nobody")).toBeNull();
  });

  it("reads only the thread's own environment", () => {
    expect(status(envB, "blocked-author")).toBeNull();
    expect(status(envB, "review-pr")).toBeNull();
    expect(status(envB, "running-author")).toBeNull();
  });
});

describe("factoryFleetRowAction", () => {
  const at = "2026-10-26T10:00:00.000Z";
  const pullRequest = { number: 7, url: "https://github.com/acme/alpha/pull/7" };
  const action = (overrides: Partial<FactoryDelivery>) =>
    factoryFleetRowAction(delivery("d", at, overrides));

  it("offers resume for a blocked and for a stopped delivery", () => {
    expect(action({ status: "blocked", blockReason: "repeated_failure" })).toBe("resume");
    expect(action({ status: "stopped", stage: { name: "verify", kind: "command" } })).toBe(
      "resume",
    );
  });

  it.each(["unsupported_stage", "allowance_exhausted"] as const)(
    "offers nothing for a delivery blocked by %s, which Resume cannot move",
    (blockReason) => {
      expect(action({ status: "blocked", blockReason })).toBeNull();
    },
  );

  it("offers answer, on the thread that asked, for a delivery blocked on its owner's decision", () => {
    const asking = ThreadId.make("thread-reviewer");
    const blocked = delivery("d", at, {
      status: "blocked",
      blockReason: "owner_decision",
      stage: { name: "review", kind: "agent" },
      askingThreadId: asking,
    });
    expect(factoryFleetRowAction(blocked)).toBe("answer");
    const [row] = factoryFleet([env(envA, [blocked])]);
    expect(row?.action).toBe("answer");
    expect(row?.askingThreadId).toBe(asking);
    // Resume stays offered, for going on without an answer.
    expect(row?.controls.resume).toBe(true);
  });

  it("says who asks and what, then that a reply answers it, each on its own line", () => {
    const questions = Array.from(
      { length: 6 },
      (_, index) => `Which crash reporter should release ${index + 1} use: Sentry or Bugsnag?`,
    );
    const [row] = factoryFleet([
      env(envA, [
        delivery("d", at, {
          status: "blocked",
          blockReason: "owner_decision",
          stage: { name: "author", kind: "agent" },
          askingThreadId: ThreadId.make("thread-author"),
          needsYou: [
            "The author needs your decision to go on:",
            ...questions.slice(0, 5).map((question) => `- ${question}`),
            "- and 1 more in the delivery's thread.",
            "Reply in the author's thread to answer, or comment on the item and Resume.",
          ].join("\n"),
        }),
      ]),
    ]);
    expect(row?.answer).toEqual({
      asks: `The author asks: ${questions[0]}`,
      reply: "A reply in its thread answers it.",
    });
    // The row's line is the ask alone, so a clamped row never cuts the reply line off.
    expect(factoryFleetRowLine(row!)).toBe(`The author asks: ${questions[0]}`);
    const parts = factoryFleetRowMeta(row!, {
      project: "Alpha",
      environment: undefined,
      nowMs: Date.parse(at),
      resolve: mFallback,
    });
    expect(parts.slice(-2)).toEqual([
      { kind: "reason", text: `The author asks: ${questions[0]}` },
      { kind: "reply", text: "A reply in its thread answers it." },
    ]);
  });

  it("names the reviewer as the asker of a review's owner decision", () => {
    const [row] = factoryFleet([
      env(envA, [
        delivery("d", at, {
          status: "blocked",
          blockReason: "owner_decision",
          stage: { name: "review", kind: "agent" },
          askingThreadId: ThreadId.make("thread-reviewer"),
          needsYou:
            "The reviewer needs your decision to go on:\n- Criterion 1 (Screenshots exist): Add approved PNGs\nReply in the reviewer's thread to answer, or comment on the item and Resume.",
        }),
      ]),
    ]);
    expect(row?.answer?.asks).toBe("The reviewer asks: Add approved PNGs");
  });

  it("keeps resume for an owner decision from a server that names no asking thread", () => {
    expect(action({ status: "blocked", blockReason: "owner_decision" })).toBe("resume");
  });

  it.each(["repeated_failure", "run_ended", "review_changes_required"] as const)(
    "keeps resume, with no asking thread, for a delivery blocked by %s",
    (blockReason) => {
      const [row] = factoryFleet([
        env(envA, [delivery("d", at, { status: "blocked", blockReason })]),
      ]);
      expect(row?.action).toBe("resume");
      expect(row?.askingThreadId).toBeUndefined();
      expect(row?.answer).toBeUndefined();
    },
  );

  it("offers resume for a delivery blocked by run_ended", () => {
    expect(action({ status: "blocked", blockReason: "run_ended" })).toBe("resume");
  });

  it("offers review_plan for a delivery waiting at its plan gate", () => {
    expect(action({ status: "waiting", stage: { name: "approve_plan", kind: "gate" } })).toBe(
      "review_plan",
    );
  });

  it("offers merge for an open pull request with nothing under way", () => {
    expect(action({ status: "pr_open", proceeding: false, pullRequest })).toBe("merge");
  });

  it("offers nothing for a delivery that moves on by itself", () => {
    expect(action({ status: "running", stage: { name: "author", kind: "agent" } })).toBeNull();
    expect(action({ status: "stopping" })).toBeNull();
    expect(action({ status: "queued" })).toBeNull();
    expect(action({ status: "pr_open", proceeding: true, pullRequest })).toBeNull();
  });

  it("offers nothing on a delivery this build cannot fully read", () => {
    expect(action({ status: "unknown" })).toBeNull();
    expect(action({ status: "waiting", stage: { name: "unknown", kind: "gate" } })).toBeNull();
    expect(action({ status: "blocked", stage: { name: "verify", kind: "unknown" } })).toBeNull();
  });

  it("is what each fleet row carries", () => {
    const rows = factoryFleet([
      env(envA, [
        delivery("blocked", at, { status: "blocked" }),
        delivery("running", "2026-10-26T09:00:00.000Z"),
      ]),
    ]);
    expect(rows.map((row) => row.action)).toEqual(["resume", null]);
  });
});

describe("factoryNeedsYouCount", () => {
  it("counts every delivery whose move is the owner's, and none that move on or have ended", () => {
    const at = "2026-10-26T10:00:00.000Z";
    const rows = factoryFleet([
      env(envA, [
        delivery("blocked", at, { status: "blocked", blockReason: "repeated_failure" }),
        delivery("waiting", at, {
          status: "waiting",
          stage: { name: "approve_plan", kind: "gate" },
        }),
        delivery("stopped", at, { status: "stopped" }),
        delivery("pr", at, { status: "pr_open", proceeding: false }),
        delivery("following-up", at, { status: "pr_open", proceeding: true }),
        delivery("running", at, { status: "running" }),
        delivery("done", at, { status: "done" }),
        delivery("cancelled", at, { status: "cancelled" }),
      ]),
      env(envB, [delivery("b-blocked", at, { status: "blocked", needsYou: "Review failed." })]),
    ]);
    expect(factoryNeedsYouCount(rows)).toBe(5);
  });

  it("is 0 for no rows", () => {
    expect(factoryNeedsYouCount([])).toBe(0);
  });
});

const metaText = (row: { meta: ReadonlyArray<{ text: string }> } | undefined) =>
  row?.meta.map((part) => part.text).join(" · ");

describe("factoryFinishedRows", () => {
  const nowMs = Date.parse("2026-12-05T15:00:00.000Z");
  const merged = {
    deliveryId: FactoryDeliveryId.make("delivery-merged"),
    projectId: projectA,
    itemRef: { sourceId, itemId: WorkItemId.make("fd-aaaaaa") },
    key: "fd-aaaaaa",
    title: "Format durations",
    status: "done",
    pullRequest: { number: 9, url: "https://example.test/pull/9" },
    startedAt: "2026-12-05T14:26:30.000Z",
    endedAt: "2026-12-05T14:52:00.000Z",
    stage: "follow_through",
  } as const;
  const cancelled = {
    deliveryId: FactoryDeliveryId.make("delivery-cancelled"),
    projectId: projectB,
    itemRef: { sourceId, itemId: WorkItemId.make("fd-bbbbbb") },
    status: "cancelled",
    startedAt: "2026-12-05T14:40:00.000Z",
    endedAt: "2026-12-05T14:48:00.000Z",
    stage: "author",
  } as const;

  it("reads a merged delivery by its pull request, when it ended and how long it took to the minute", () => {
    const [row] = factoryFinishedRows([{ environmentId: envA, deliveries: [merged] }], nowMs);
    expect(row).toMatchObject({
      key: "env-a:delivery-merged",
      itemKey: "fd-aaaaaa",
      title: "Format durations",
      outcome: "merged",
      outcomeLabel: "Merged",
      pullRequest: { number: 9, url: "https://example.test/pull/9" },
    });
    expect(row?.meta).toEqual([
      { text: "PR #9", url: "https://example.test/pull/9" },
      { text: "8m ago" },
      { text: "took 26m" },
    ]);
  });

  it("reads a cancelled delivery by the stage it stopped at, newest ended first", () => {
    const rows = factoryFinishedRows(
      [
        { environmentId: envB, deliveries: [cancelled] },
        { environmentId: envA, deliveries: [merged] },
        { environmentId: EnvironmentId.make("env-c"), deliveries: null },
      ],
      nowMs,
    );
    expect(rows.map((row) => row.key)).toEqual([
      "env-a:delivery-merged",
      "env-b:delivery-cancelled",
    ]);
    expect(rows[1]).toMatchObject({
      itemKey: undefined,
      // Its source could not be read, so its id stands in for its title.
      title: "fd-bbbbbb",
      outcome: "cancelled",
      outcomeLabel: "Cancelled",
    });
    expect(metaText(rows[1])).toBe("Stopped at Author · 12m ago");
  });

  it("says where and when an item's cancelled delivery stopped, for its Work badge", () => {
    const review = { ...cancelled, stage: "integrate" } as const;
    const note = (
      environments: Parameters<typeof factoryCancelledDeliveryNote>[0],
      environmentId = envB,
      ref = cancelled.itemRef,
    ) => factoryCancelledDeliveryNote(environments, { environmentId, ref }, nowMs);
    expect(note([{ environmentId: envB, deliveries: [review] }])).toBe(
      "Stopped at Review, 12m ago",
    );
    // Another environment's delivery of the same item, a merged item and an unlisted one say nothing.
    expect(note([{ environmentId: envA, deliveries: [review] }])).toBeNull();
    expect(note([{ environmentId: envA, deliveries: [merged] }], envA, merged.itemRef)).toBeNull();
    expect(note([{ environmentId: envB, deliveries: null }])).toBeNull();
    // Delivered again and merged since, its newest delivery is not a cancel.
    const shipped = {
      ...merged,
      deliveryId: FactoryDeliveryId.make("delivery-shipped"),
      projectId: projectB,
      itemRef: cancelled.itemRef,
    };
    expect(note([{ environmentId: envB, deliveries: [review, shipped] }])).toBeNull();
  });

  it("starts the finished window a day back on the hour, so its readers share one read", () => {
    expect(factoryFinishedSince(Date.parse("2026-12-05T15:42:30.000Z"))).toBe(
      "2026-12-04T15:00:00.000Z",
    );
  });

  it("names the stage by its strip's step, and says only Stopped without one", () => {
    const [review] = factoryFinishedRows(
      [{ environmentId: envB, deliveries: [{ ...cancelled, stage: "integrate" }] }],
      nowMs,
    );
    expect(metaText(review)).toBe("Stopped at Review · 12m ago");
    const [unknown] = factoryFinishedRows(
      [{ environmentId: envB, deliveries: [{ ...cancelled, stage: "unknown" }] }],
      nowMs,
    );
    expect(metaText(unknown)).toBe("Stopped · 12m ago");
  });

  it("reads a cancelled delivery whose item is done as merged by hand", () => {
    const [withPullRequest, withoutPullRequest] = factoryFinishedRows(
      [
        {
          environmentId: envB,
          deliveries: [
            {
              ...cancelled,
              stage: "pr",
              itemDone: true,
              pullRequest: { number: 65, url: "https://example.test/pull/65" },
            },
            {
              ...cancelled,
              deliveryId: FactoryDeliveryId.make("z-hand"),
              itemRef: { sourceId, itemId: WorkItemId.make("fd-zhand") },
              itemDone: true,
            },
          ],
        },
      ],
      nowMs,
    );
    expect(withPullRequest).toMatchObject({
      outcome: "mergedByHand",
      outcomeLabel: "Merged by hand",
    });
    expect(withPullRequest?.meta[0]).toEqual({
      text: "PR #65",
      url: "https://example.test/pull/65",
    });
    expect(metaText(withPullRequest)).toBe("PR #65 · merged by hand · 12m ago");
    // A pull request it never recorded still reads as merged by hand.
    expect(metaText(withoutPullRequest)).toBe("merged by hand · 12m ago");
  });

  it("names each row's project first only when asked to", () => {
    const environments = [
      { environmentId: envA, deliveries: [merged] },
      { environmentId: envB, deliveries: [cancelled] },
    ];
    const named = factoryFinishedRows(environments, nowMs, undefined, {
      projectTitle: (_environmentId, projectId) => `title of ${projectId}`,
    });
    expect(named.map(metaText)).toEqual([
      `title of ${projectA} · PR #9 · 8m ago · took 26m`,
      `title of ${projectB} · Stopped at Author · 12m ago`,
    ]);
    expect(factoryFinishedRows(environments, nowMs).map(metaText)).toEqual([
      "PR #9 · 8m ago · took 26m",
      "Stopped at Author · 12m ago",
    ]);
  });

  it("leaves out a status this build does not know", () => {
    expect(
      factoryFinishedRows(
        [{ environmentId: envA, deliveries: [{ ...merged, status: "unknown" }] }],
        nowMs,
      ),
    ).toEqual([]);
  });
});

describe("factoryMinutesLabel", () => {
  it("rounds to the minute, in hours and minutes above an hour", () => {
    expect(factoryMinutesLabel(10_000)).toBe("1m");
    expect(factoryMinutesLabel(25 * 60_000 + 58_000)).toBe("26m");
    expect(factoryMinutesLabel(60 * 60_000)).toBe("1h");
    expect(factoryMinutesLabel(7 * 3_600_000 + 39 * 60_000 + 10_000)).toBe("7h 39m");
  });
});

describe("factoryFinished", () => {
  const nowMs = Date.parse("2026-12-05T15:00:00.000Z");
  const done = (id: string, endedAt: string, pullRequest?: number) =>
    ({
      deliveryId: FactoryDeliveryId.make(id),
      projectId: projectA,
      itemRef: { sourceId, itemId: WorkItemId.make(id) },
      status: "done",
      ...(pullRequest === undefined
        ? {}
        : {
            pullRequest: { number: pullRequest, url: `https://example.test/pull/${pullRequest}` },
          }),
      startedAt: "2026-12-05T10:00:00.000Z",
      endedAt,
      stage: "follow_through",
    }) as const;
  const cancelled = {
    deliveryId: FactoryDeliveryId.make("fd-cancel"),
    projectId: projectA,
    itemRef: { sourceId, itemId: WorkItemId.make("fd-cancel") },
    status: "cancelled",
    startedAt: "2026-12-05T10:00:00.000Z",
    endedAt: "2026-12-05T12:00:00.000Z",
    stage: "verify",
  } as const;

  it("lists merged and not merged together, newest ended first, under the servers' uncapped counts", () => {
    const finished = factoryFinished(
      [
        {
          environmentId: envA,
          deliveries: [
            done("fd-old", "2026-12-05T11:00:00.000Z", 7),
            cancelled,
            done("fd-new", "2026-12-05T14:52:00.000Z", 9),
          ],
          done: 60,
          cancelled: 1,
        },
      ],
      nowMs,
    );
    expect(finished.rows.map((row) => row.deliveryId)).toEqual(["fd-new", "fd-cancel", "fd-old"]);
    expect(finished.counts).toBe("60 merged · 1 cancelled");
    expect(finished.newestMerged).toBe("newest PR #9, 8m ago");
    expect(finished.truncated).toBe("Showing the newest 3 of 61.");
  });

  it("keeps a cancel cancelled when Factory merged the same item on a later delivery", () => {
    const item = { sourceId, itemId: WorkItemId.make("fd-again") };
    const finished = factoryFinished(
      [
        {
          environmentId: envA,
          deliveries: [
            {
              ...done("fd-second", "2026-12-05T14:52:00.000Z", 70),
              itemRef: item,
            },
            {
              ...cancelled,
              itemRef: item,
              itemDone: true,
              pullRequest: { number: 69, url: "https://example.test/pull/69" },
            },
          ],
          done: 1,
          cancelled: 1,
        },
      ],
      nowMs,
    );
    expect(finished.rows.map((row) => [row.deliveryId, row.outcome])).toEqual([
      ["fd-second", "merged"],
      ["fd-cancel", "cancelled"],
    ]);
    expect(finished.rows[1]?.meta.map((part) => part.text)).toEqual([
      "Stopped at Verify",
      "3h ago",
    ]);
    expect(finished.counts).toBe("1 merged · 1 cancelled");
  });

  it("reads only the newer of two cancels of an item merged by hand as merged by hand", () => {
    const item = { sourceId, itemId: WorkItemId.make("fd-twice") };
    const finished = factoryFinished(
      [
        {
          environmentId: envA,
          deliveries: [
            { ...cancelled, itemRef: item, itemDone: true },
            {
              ...cancelled,
              deliveryId: FactoryDeliveryId.make("fd-cancel-later"),
              itemRef: item,
              itemDone: true,
              endedAt: "2026-12-05T13:00:00.000Z",
            },
          ],
          done: 0,
          cancelled: 2,
        },
      ],
      nowMs,
    );
    expect(finished.rows.map((row) => [row.deliveryId, row.outcome])).toEqual([
      ["fd-cancel-later", "mergedByHand"],
      ["fd-cancel", "cancelled"],
    ]);
    expect(finished.counts).toBe("1 merged · 1 cancelled");
    // Counted from the rows alone, as a project's tab does, the same holds.
    expect(
      factoryFinished(
        [
          {
            environmentId: envA,
            deliveries: [
              { ...cancelled, itemRef: item, itemDone: true },
              {
                ...cancelled,
                deliveryId: FactoryDeliveryId.make("fd-cancel-later"),
                itemRef: item,
                itemDone: true,
                endedAt: "2026-12-05T13:00:00.000Z",
              },
            ],
          },
        ],
        nowMs,
      ).counts,
    ).toBe("1 merged · 1 cancelled");
  });

  it("counts a cancelled delivery whose pull request merged by hand as merged", () => {
    const finished = factoryFinished(
      [
        {
          environmentId: envA,
          deliveries: [
            done("fd-old", "2026-12-05T11:00:00.000Z", 7),
            {
              ...cancelled,
              itemDone: true,
              pullRequest: { number: 65, url: "https://example.test/pull/65" },
            },
          ],
          done: 1,
          cancelled: 1,
        },
      ],
      nowMs,
    );
    expect(finished.rows.map((row) => row.outcome)).toEqual(["mergedByHand", "merged"]);
    expect(finished.counts).toBe("2 merged");
    // The newest that shipped is the one merged by hand.
    expect(finished.newestMerged).toBe("newest PR #65, 3h ago");
    expect(finished.truncated).toBeNull();

    // A narrowed list has no server counts and counts its rows the same way.
    const narrowed = factoryFinished(
      [
        {
          environmentId: envA,
          deliveries: [
            { ...cancelled, itemDone: true },
            {
              ...cancelled,
              deliveryId: FactoryDeliveryId.make("fd-other"),
              itemRef: { sourceId, itemId: WorkItemId.make("fd-other") },
            },
          ],
        },
      ],
      nowMs,
    );
    expect(narrowed.counts).toBe("1 merged · 1 cancelled");
  });

  it("names the newest pull request's project only when the list spans projects", () => {
    const environments = [
      { environmentId: envA, deliveries: [done("fd-new", "2026-12-05T14:52:00.000Z", 9)] },
    ];
    expect(
      factoryFinished(environments, nowMs, undefined, { projectTitle: () => "app" }).newestMerged,
    ).toBe("newest PR #9 in app, 8m ago");
    expect(factoryFinished(environments, nowMs).newestMerged).toBe("newest PR #9, 8m ago");
  });

  it("counts its rows for a server that gives no counts, leaving a zero part out", () => {
    const merged = factoryFinished(
      [
        {
          environmentId: envA,
          deliveries: [
            done("fd-nopr", "2026-12-05T14:59:00.000Z"),
            done("fd-pr", "2026-12-05T13:00:00.000Z", 4),
          ],
        },
        { environmentId: envB, deliveries: null },
      ],
      nowMs,
    );
    expect(merged.counts).toBe("2 merged");
    // The newest merged pull request, past a newer delivery that has none.
    expect(merged.newestMerged).toBe("newest PR #4, 2h ago");
    expect(merged.truncated).toBeNull();

    const onlyCancelled = factoryFinished(
      [{ environmentId: envA, deliveries: [cancelled], done: 0, cancelled: 1 }],
      nowMs,
    );
    expect(onlyCancelled.counts).toBe("1 cancelled");
    expect(onlyCancelled.newestMerged).toBeNull();
    expect(factoryFinished([], nowMs).counts).toBe("");
  });
});

describe("factoryWorkRowLine", () => {
  const [row] = factoryFleet([
    env(envA, [
      delivery("blocked", "2026-10-26T09:00:00.000Z", {
        status: "blocked",
        needsYou: "\n  Verify failed: 2 tests\nsecond line",
      }),
    ]),
  ]);
  const presentation = row!.presentation;

  it("leads with the action, then says Factory stopped with the first line of why", () => {
    expect(factoryWorkRowLine(row!)).toBe(
      "Fix what it names, then Resume or cancel it\nFactory stopped: Verify failed: 2 tests",
    );
  });

  // As the server words a push refused for a token scope, and the command it carries beside it.
  const command = "gh auth refresh -h github.com -s workflow";
  const [scoped] = factoryFleet([
    env(envA, [
      delivery("scoped", "2026-10-26T09:00:00.000Z", {
        status: "blocked",
        blockReason: "credential_scope",
        blockCommand: command,
        needsYou:
          "Factory could not open the pull request: github.com refused the push because the credential lacks the `workflow` scope, which .github/workflows/ci.yml needs. Run `gh auth refresh -h github.com -s workflow` on the machine that runs this project, then Resume.",
      }),
    ]),
  ]);

  it("leads a token-scope block with the whole command on both rows", () => {
    const action = `Run \`${command}\`, then Resume`;
    expect(scoped!.blockedLine?.command).toBe(command);
    const workLines = factoryWorkRowLine(scoped!)?.split("\n");
    expect(workLines?.[0]).toBe(action);
    expect(workLines?.[1]).toMatch(/^Factory stopped: Factory could not open the pull request/);
    const fleetLines = factoryFleetRowLine(scoped!)?.split("\n");
    expect(fleetLines?.[0]).toBe(action);
    expect(fleetLines?.[1]).toMatch(/^Factory could not open the pull request/);
  });

  it("leads each kind of block's Factory row with its action, its reason on one line after", () => {
    const [failed] = factoryFleet([
      env(envA, [
        delivery("failed", "2026-10-26T09:00:00.000Z", {
          status: "blocked",
          blockReason: "merge_conflict",
          needsYou: "The branch conflicts with its base.\nin a.ts",
        }),
      ]),
    ]);
    expect(factoryFleetRowLine(failed!)).toBe(
      "Resolve the conflicts or Resume to let the author try\nThe branch conflicts with its base. in a.ts",
    );
  });

  it("leads with the owner's question for a block on their decision", () => {
    const [asking] = factoryFleet([
      env(envA, [
        delivery("asking", "2026-10-26T09:00:00.000Z", {
          status: "blocked",
          blockReason: "owner_decision",
          needsYou:
            "The reviewer needs your decision to go on:\n- Criterion 1 (The workflow runs on push (main only)): Enable GitHub Actions on the repository and add the dependency secret\nAnswer in a comment on the item, then Resume.",
        }),
      ]),
    ]);
    expect(factoryWorkRowLine(asking!)).toBe(
      "Enable GitHub Actions on the repository and add the dependency secret",
    );
    // Its Factory row says what was asked, with no action line before it.
    expect(factoryFleetRowLine(asking!, mFallback)).toMatch(/^The reviewer needs your decision/);
    expect(factoryFleetRowLine(asking!, mFallback)).toContain(
      "Enable GitHub Actions on the repository and add the dependency secret",
    );
  });

  it("leads with the pull request's line when one waits on its owner", () => {
    expect(
      factoryWorkRowLine({
        presentation,
        pullRequestLine: "PR #4",
        needsYou: "x",
        blockedLine: undefined,
      }),
    ).toBe("PR #4");
  });

  it("says nothing for a delivery that moves on by itself", () => {
    expect(
      factoryWorkRowLine({
        presentation: { ...presentation, yours: false },
        pullRequestLine: undefined,
        needsYou: "x",
        blockedLine: { ask: true, text: "x" },
      }),
    ).toBeUndefined();
  });
});

describe("a delivery whose thread waits on its owner", () => {
  const at = "2026-10-26T10:00:00.000Z";
  const threadId = ThreadId.make("thread-author");
  const approval = (overrides: Partial<FactoryPendingAction> = {}): FactoryPendingAction => ({
    kind: "command",
    runClass: "factory",
    runtimeMode: "approval-required",
    threadId,
    projectId: projectA,
    requestId: "request-1",
    capability: "live",
    ...overrides,
  });
  const running = (items: ReadonlyArray<FactoryPendingAction>, overrides = {}) =>
    delivery("asking", at, {
      status: "running",
      stage: { name: "author", kind: "agent" },
      threads: { author: threadId },
      ...(items.length === 0 ? {} : { pendingActions: { items, omitted: 0, complete: true } }),
      ...overrides,
    });
  const rowOf = (subject: FactoryDelivery) => factoryFleet([env(envA, [subject])])[0]!;

  it("is the owner's move, counted and listed first, with one pending approval", () => {
    const row = rowOf(running([approval()]));
    expect(row.presentation).toMatchObject({ yours: true, tone: "yours" });
    expect(factoryNeedsYouCount([row])).toBe(1);
    expect(
      keys([env(envA, [delivery("other", "2026-10-27T10:00:00.000Z"), running([approval()])])]),
    ).toEqual([`${envA}:asking`, `${envA}:other`]);
  });

  it("is presented as running, and not counted, with none", () => {
    const row = rowOf(running([]));
    expect(row.presentation).toMatchObject({ yours: false, tone: "working" });
    expect(factoryNeedsYouCount([row])).toBe(0);
    expect(row.action).toBeNull();
    expect(row.waitsOnThreadId).toBeUndefined();
  });

  it("does not count what its plan gate or an awaited child asks, decided elsewhere", () => {
    const child = { sourceId, itemId: WorkItemId.make("item-child") };
    const row = rowOf(
      running([
        approval({ kind: "plan_gate", threadId: null, item: child }),
        approval({
          kind: "host_policy",
          threadId: ThreadId.make("thread-child-author"),
          item: child,
        }),
      ]),
    );
    expect(row.presentation.yours).toBe(false);
  });

  it("leaves a request on a child's thread, listed on its parent too, to the child alone", () => {
    const childThread = ThreadId.make("thread-child-author");
    const request = approval({ threadId: childThread });
    const parent = running([request], { childIds: [FactoryDeliveryId.make("child")] });
    const child = delivery("child", "2026-10-25T10:00:00.000Z", {
      parentId: FactoryDeliveryId.make("asking"),
      status: "running",
      threads: { author: childThread },
      pendingActions: { items: [request], omitted: 0, complete: true },
    });
    const rows = factoryFleet([env(envA, [parent, child])]);
    expect(rows.map((row) => [row.key, row.presentation.yours, row.action])).toEqual([
      [`${envA}:child`, true, "decide"],
      [`${envA}:asking`, false, null],
    ]);
    expect(factoryNeedsYouCount(rows)).toBe(1);
    const parentRef = { sourceId, itemId: WorkItemId.make("item-asking") };
    expect(factoryWorkListGroupHint(rows, { environmentId: envA, ref: parentRef })).toBe("working");
  });

  it("sits under Needs you in Work, saying what it waits for", () => {
    const row = rowOf(running([approval()]));
    const ref = { sourceId, itemId: WorkItemId.make("item-asking") };
    expect(factoryWorkListGroupHint([row], { environmentId: envA, ref })).toBe("yours");
    expect(factoryWorkRowLine(row)).toBe("Provider or session permission");
    expect(row.needsYou).toBe("Provider or session permission");
    expect(factoryWorkListGroupHint([rowOf(running([]))], { environmentId: envA, ref })).toBe(
      "working",
    );
  });

  it("offers to open the thread where it is decided", () => {
    const row = rowOf(running([approval()]));
    expect(row.action).toBe("decide");
    expect(row.waitsOnThreadId).toBe(threadId);
    expect(factoryFleetRowAction(running([approval({ kind: "user_input" })]))).toBe("decide");
  });

  it("keeps the move it already offers when one is pending too", () => {
    expect(
      factoryFleetRowAction(
        running([approval()], { status: "blocked", blockReason: "repeated_failure" }),
      ),
    ).toBe("resume");
  });
});

describe("factorySummaryParts", () => {
  const at = "2026-12-11T10:00:00.000Z";
  const texts = (parts: ReturnType<typeof factorySummaryParts>) => parts.map((part) => part.text);

  it("reads running, need you, queued and merged, in that order", () => {
    const rows = factoryFleet([
      env(envA, [
        delivery("one", at),
        delivery("two", at, { status: "approved" }),
        delivery("blocked", at, { status: "blocked", blockReason: "repeated_failure" }),
      ]),
    ]);
    const parts = factorySummaryParts({
      rows,
      upNext: [
        { rows: [1, 2, 3], more: false },
        { rows: [4], more: false },
      ],
      merged: 3,
    });
    expect(texts(parts)).toEqual(["2 running", "1 needs you", "4 queued", "3 merged today"]);
    expect(parts.map((part) => part.kind)).toEqual(["running", "needsYou", "queued", "merged"]);
  });

  it("leaves out a part that is zero and marks a queue with more to list", () => {
    const rows = factoryFleet([
      env(envA, [
        delivery("blocked", at, { status: "blocked", blockReason: "repeated_failure" }),
        delivery("stopped", at, { status: "stopped" }),
      ]),
    ]);
    expect(
      texts(factorySummaryParts({ rows, upNext: [{ rows: [1], more: true }], merged: 0 })),
    ).toEqual(["2 need you", "1+ queued"]);
    expect(factorySummaryParts({ rows: [], upNext: [], merged: 0 })).toEqual([]);
  });
});

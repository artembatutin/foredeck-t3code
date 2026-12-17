import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { ForwardCompatibleArray } from "../../baseSchemas.ts";
import { WORK_MANAGEMENT_CAPABILITY } from "./capability.ts";
import {
  isWorkNativeStatus,
  parseWorkItemRefString,
  WorkError,
  WorkErrorReason,
  WorkItemId,
  WorkItemRef,
  workItemRefString,
  WorkItemTitle,
  WorkLinksQuery,
  WorkLinksResult,
  WorkListQuery,
  workListQueryFilters,
  WorkListResult,
  WorkNativeStatus,
  WorkProjectDirectory,
  WorkSearchText,
  WorkSetStatusInput,
  WorkSourceConfig,
  workSourceClosesOnMerge,
  workSourceItemTemplate,
  WORK_ITEM_TEMPLATE_MAX_CHARS,
  WorkSourceId,
  WorkSourceSaveInput,
  WorkSourceList,
  WorkStartThreadInput,
  WorkStatus,
  WorkItemDetail,
  WorkTimeTracking,
  workItemScopeChanged,
  WorkGitHubSourceConfig,
  WorkItemSummary,
  WorkJiraSourceConfig,
  WorkMarkdownSourceConfig,
  WorkSentrySourceConfig,
  WorkSource,
  WorkThreadLink,
} from "./index.ts";

const uuid = "7e2aa85e-9347-44ce-b019-cb8dfd365b20";
const decodeRef = Schema.decodeUnknownSync(WorkItemRef);

describe("WorkSourceId", () => {
  const decode = Schema.decodeUnknownSync(WorkSourceId);

  it.each(["", "source-1", uuid.slice(0, -1), uuid.replaceAll("-", ""), 42, null])(
    "rejects %j",
    (value) => {
      expect(() => decode(value)).toThrow();
    },
  );

  it("canonicalizes case so one UUID has one identity", () => {
    expect(decode(uuid.toUpperCase())).toBe(uuid);
  });
});

describe("WorkItemId", () => {
  const decode = Schema.decodeUnknownSync(WorkItemId);

  it.each(["fd-7k3qa2", "123", "PROJ-12", "a.b_c-d", "x".repeat(64)])("accepts %j", (id) => {
    expect(decode(id)).toBe(id);
  });

  it.each(["", "-lead", ".lead", "has space", "a/b", "a:b", "x".repeat(65), 7, null])(
    "rejects %j",
    (id) => {
      expect(() => decode(id)).toThrow();
    },
  );
});

describe("WorkItemRef strings", () => {
  const ref = decodeRef({ sourceId: uuid, itemId: "PROJ-12" });

  it("round-trips through the one-string form", () => {
    expect(workItemRefString(ref)).toBe(`${uuid}:PROJ-12`);
    expect(parseWorkItemRefString(`${uuid}:PROJ-12`)).toEqual(ref);
    expect(parseWorkItemRefString(`${uuid.toUpperCase()}:PROJ-12`)).toEqual(ref);
  });

  it.each(["", "PROJ-12", `${uuid}:`, `:PROJ-12`, `source-1:PROJ-12`, `${uuid}:a b`])(
    "reads %j as no ref",
    (value) => {
      expect(parseWorkItemRefString(value)).toBeUndefined();
    },
  );
});

describe("WorkProjectDirectory", () => {
  const decode = Schema.decodeUnknownSync(WorkProjectDirectory);

  it.each(["work", ".foredeck/work", "docs/work", "Work Items/2026", "a".repeat(1024)])(
    "accepts %j",
    (directory) => {
      expect(decode(directory)).toBe(directory);
    },
  );

  it.each([
    "",
    ".",
    "/",
    "/abs/work",
    "..",
    "../work",
    "work/..",
    "./work",
    "work/",
    "a//b",
    ".git",
    ".git/x",
    "docs/.GIT/work",
    "work\\items",
    "C:/work",
    "wo\u0000rk",
    "two\nlines",
    "a".repeat(1025),
  ])("rejects %j", (directory) => {
    expect(() => decode(directory)).toThrow();
  });
});

describe("bounded text", () => {
  const decodeTitle = Schema.decodeUnknownSync(WorkItemTitle);
  const decodeSearch = Schema.decodeUnknownSync(WorkSearchText);

  it.each(["a", "a".repeat(512), "Keep selected source after reconnect"])(
    "accepts the title %j",
    (title) => {
      expect(decodeTitle(title)).toBe(title);
    },
  );

  it.each(["", "a".repeat(513), "   ", "two\nlines", "carriage\rreturn"])(
    "rejects the title %j",
    (title) => {
      expect(() => decodeTitle(title)).toThrow();
    },
  );

  it("bounds search text at 2000 characters", () => {
    expect(decodeSearch("a".repeat(2000))).toHaveLength(2000);
    expect(() => decodeSearch("a".repeat(2001))).toThrow();
  });
});

describe("WorkSourceConfig", () => {
  const decode = Schema.decodeUnknownSync(WorkSourceConfig);

  it("defaults a Markdown source to auto-start", () => {
    expect(decode({ kind: "markdown", directory: ".foredeck/work" })).toEqual({
      kind: "markdown",
      directory: ".foredeck/work",
      autoStart: true,
    });
  });

  describe("a Markdown source's statuses", () => {
    const builtIn = [
      { id: "todo", name: "To do", status: "todo" },
      { id: "in_progress", name: "In progress", status: "in_progress" },
      { id: "done", name: "Done", status: "done" },
      { id: "cancelled", name: "Cancelled", status: "cancelled" },
    ];
    const withStatuses = (statuses: ReadonlyArray<unknown>) => ({
      kind: "markdown",
      directory: "work",
      statuses,
    });
    const review = { id: "in_review", name: "In review", status: "in_progress" };

    it("keeps the owner's statuses in their order beside the built-in ones", () => {
      const statuses = [builtIn[0], builtIn[1], review, builtIn[2], builtIn[3]];
      expect(decode(withStatuses(statuses))).toEqual({
        kind: "markdown",
        directory: "work",
        autoStart: true,
        statuses,
      });
    });

    it("refuses a missing built-in status, a reused id and an id that is not a word", () => {
      expect(() => decode(withStatuses(builtIn.slice(1)))).toThrow(/cannot be removed/);
      expect(() => decode(withStatuses([...builtIn, review, review]))).toThrow(/own id/);
      expect(() => decode(withStatuses([...builtIn, { ...review, id: "In review" }]))).toThrow();
      expect(() =>
        decode(withStatuses([...builtIn.slice(1), { id: "todo", name: "To do", status: "done" }])),
      ).toThrow(/counts as itself/);
    });

    it("takes at most twelve statuses of the owner's own", () => {
      const own = (count: number) =>
        Array.from({ length: count }, (_, index) => ({
          id: `step_${index}`,
          name: `Step ${index}`,
          status: "in_progress",
        }));
      expect(decode(withStatuses([...builtIn, ...own(12)]))).toHaveProperty("statuses");
      expect(() => decode(withStatuses([...builtIn, ...own(13)]))).toThrow(/at most 12/);
    });
  });

  it("keeps GitHub and Jira identities whole", () => {
    const github = { kind: "github", host: "github.com", owner: "o", name: "r" };
    const jira = {
      kind: "jira",
      siteUrl: "https://x.atlassian.net",
      projectKey: "PROJ",
      email: "me@example.com",
    };
    expect(decode(github)).toEqual(github);
    expect(decode(jira)).toEqual(jira);
  });

  it("defaults a Sentry source to sentry.io and unresolved issues", () => {
    expect(decode({ kind: "sentry", organization: "acme", projects: ["web"] })).toEqual({
      kind: "sentry",
      baseUrl: "https://sentry.io",
      organization: "acme",
      projects: ["web"],
      query: "is:unresolved",
    });
  });

  it.each([
    { kind: "markdown", directory: ".foredeck/work" },
    { kind: "github", host: "github.com", owner: "o", name: "r" },
    {
      kind: "jira",
      siteUrl: "https://x.atlassian.net",
      projectKey: "PROJ",
      email: "me@example.com",
    },
    { kind: "sentry", organization: "acme", projects: ["web"] },
  ])("reads closing on merge as off for a $kind source until it is saved on", (config) => {
    const absent = decode(config);
    expect("closeOnMerge" in absent).toBe(false);
    expect(workSourceClosesOnMerge(absent)).toBe(false);
    expect(workSourceClosesOnMerge(decode({ ...config, closeOnMerge: false }))).toBe(false);
    expect(workSourceClosesOnMerge(decode({ ...config, closeOnMerge: true }))).toBe(true);
  });

  it.each([
    { kind: "markdown", directory: ".foredeck/work" },
    { kind: "github", host: "github.com", owner: "o", name: "r" },
    {
      kind: "jira",
      siteUrl: "https://x.atlassian.net",
      projectKey: "PROJ",
      email: "me@example.com",
    },
  ])("carries an item template on a $kind source, up to its limit", (config) => {
    const template = "## Acceptance criteria\n\n- ";
    expect(workSourceItemTemplate(decode({ ...config, itemTemplate: template }))).toBe(template);
    const absent = decode(config);
    expect("itemTemplate" in absent).toBe(false);
    expect(workSourceItemTemplate(absent)).toBeUndefined();
    // An empty value is how a save clears it, so it decodes.
    expect(decode({ ...config, itemTemplate: "" })).toMatchObject({ itemTemplate: "" });
    expect(workSourceItemTemplate(decode({ ...config, itemTemplate: " \n" }))).toBeUndefined();
    const longest = "x".repeat(WORK_ITEM_TEMPLATE_MAX_CHARS);
    expect(workSourceItemTemplate(decode({ ...config, itemTemplate: longest }))).toBe(longest);
    expect(() => decode({ ...config, itemTemplate: `${longest}x` })).toThrow();
  });

  it("has no item template for a Sentry source or a SonarQube backlog", () => {
    const sentry = decode({
      kind: "sentry",
      organization: "acme",
      projects: ["web"],
      itemTemplate: "## Steps",
    });
    expect(workSourceItemTemplate(sentry)).toBeUndefined();
    expect(workSourceItemTemplate(decode({ kind: "code-quality", itemTemplate: "x" }))).toBe(
      undefined,
    );
  });

  it("has no closing on merge for a SonarQube backlog", () => {
    const backlog = decode({ kind: "code-quality", closeOnMerge: true });
    expect("closeOnMerge" in backlog).toBe(false);
    expect(workSourceClosesOnMerge(backlog)).toBe(false);
  });

  it.each([
    { kind: "sentry", organization: "acme", projects: [] },
    { kind: "markdown", directory: "/abs" },
    { kind: "github", owner: "o", name: "r" },
    { kind: "jira", siteUrl: "", projectKey: "PROJ", email: "me@example.com" },
    { kind: "linear", teamId: "t" },
  ])("rejects %j", (config) => {
    expect(() => decode(config)).toThrow();
  });
});

describe("WorkSourceList", () => {
  const decode = Schema.decodeUnknownSync(WorkSourceList);
  const source = {
    sourceId: uuid,
    projectId: "project-1",
    kind: "markdown",
    identity: ".foredeck/work",
    label: "Tasks",
    config: { kind: "markdown", directory: ".foredeck/work", autoStart: true },
    state: "active",
    version: 1,
    credential: { configured: false },
    capabilities: {
      create: true,
      statuses: ["todo", "in_progress", "done", "cancelled"],
      fields: ["title", "body"],
      comments: "add",
      transitions: false,
      people: false,
    },
    health: { status: "ok" },
    updatedAt: "2026-10-20T09:15:00.000Z",
  };

  it("drops a source of a kind this build cannot read instead of failing the list", () => {
    const newer = { ...source, sourceId: "0b9d7f8e-1c2a-4e5b-9a7d-3f6e8c1b2a40", kind: "linear" };
    expect(decode({ sources: [source, newer] })).toEqual({ sources: [source] });
  });

  it("keeps a source whose capabilities or health use values from a newer server", () => {
    const newer = {
      ...source,
      capabilities: {
        ...source.capabilities,
        statuses: ["todo", "in_review"],
        fields: ["title", "estimate"],
        comments: "edit",
        filters: ["assignee", "sprint"],
      },
      health: { status: "degraded", message: "Slow" },
    };
    const [decoded] = decode({ sources: [newer] }).sources;
    expect(decoded?.capabilities).toEqual({
      ...source.capabilities,
      statuses: ["todo"],
      fields: ["title"],
      comments: "none",
      filters: ["assignee"],
    });
    expect(decoded?.health).toEqual({ status: "error", message: "Slow" });
  });

  it("keeps a source's comment box with or without the comment edits key", () => {
    const [older] = decode({ sources: [source] }).sources;
    expect(older?.capabilities.comments).toBe("add");
    expect(older?.capabilities.commentEdits).toBeUndefined();
    const [newer] = decode({
      sources: [{ ...source, capabilities: { ...source.capabilities, commentEdits: true } }],
    }).sources;
    expect(newer?.capabilities.comments).toBe("add");
    expect(newer?.capabilities.commentEdits).toBe(true);
  });
});

describe("WorkListQuery", () => {
  const decode = Schema.decodeUnknownSync(WorkListQuery);

  it("defaults to pages of 50 for one source", () => {
    expect(decode({ sourceId: uuid })).toEqual({ sourceId: uuid, limit: 50 });
  });

  it("asks for items whose status cannot be read beside the open statuses", () => {
    expect(
      decode({ sourceId: uuid, statuses: ["todo", "in_progress", "unknown"] }).statuses,
    ).toEqual(["todo", "in_progress", "unknown"]);
  });

  it("narrows to one person or unassigned items, issue types and native statuses", () => {
    const query = { assignedTo: null, types: ["Bug"], statusNames: ["In Review"] };
    expect(decode({ sourceId: uuid, ...query })).toEqual({ sourceId: uuid, limit: 50, ...query });
    expect(workListQueryFilters(query)).toEqual(["assignee", "type", "status"]);
    expect(workListQueryFilters({ assignedTo: "acc-1", types: [], statusNames: [] })).toEqual([
      "assignee",
    ]);
    expect(workListQueryFilters({})).toEqual([]);
  });

  it.each([1, 100])("accepts a page size of %d", (limit) => {
    expect(decode({ sourceId: uuid, limit }).limit).toBe(limit);
  });

  it.each([
    {},
    { sourceId: uuid, limit: 0 },
    { sourceId: uuid, limit: 101 },
    { sourceId: uuid, limit: "50" },
    { sourceId: uuid, cursor: "" },
    { sourceId: uuid, statuses: ["blocked"] },
    { sourceId: uuid, assignee: "alice" },
    { sourceId: uuid, search: "a".repeat(2001) },
  ])("rejects %j", (query) => {
    expect(() => decode(query)).toThrow();
  });
});

describe("WorkStatus", () => {
  const decode = Schema.decodeUnknownSync(WorkStatus);
  const decodeWritable = Schema.decodeUnknownSync(WorkNativeStatus);

  it.each(WorkNativeStatus.literals)("keeps native %s writable", (status) => {
    expect(decode(status)).toBe(status);
    expect(isWorkNativeStatus(status)).toBe(true);
  });

  it.each(["blocked", "archived", "DONE", "done ", "", "unknown"])(
    "decodes %j as read-only unknown, never done",
    (raw) => {
      const status = decode(raw);
      expect(status).toBe("unknown");
      expect(isWorkNativeStatus(status)).toBe(false);
      expect(() => decodeWritable(status)).toThrow();
    },
  );
});

describe("WorkSetStatusInput", () => {
  const decode = Schema.decodeUnknownSync(WorkSetStatusInput);
  const ref = { sourceId: uuid, itemId: "PROJ-12" };

  it("takes exactly one of status or transitionId", () => {
    expect(decode({ ref, status: "done" })).toEqual({ ref, status: "done" });
    expect(decode({ ref, transitionId: "31" })).toEqual({ ref, transitionId: "31" });
    expect(() => decode({ ref })).toThrow();
    expect(() => decode({ ref, status: "done", transitionId: "31" })).toThrow();
  });
});

describe("WorkLinksQuery", () => {
  const decode = Schema.decodeUnknownSync(WorkLinksQuery);

  it("accepts no selector or one selector", () => {
    expect(decode({})).toEqual({});
    expect(decode({ threadId: "thread-1" })).toEqual({ threadId: "thread-1" });
    expect(decode({ projectId: "project-1" })).toEqual({ projectId: "project-1" });
    expect(() => decode({ threadId: "thread-1", projectId: "project-1" })).toThrow();
  });
});

describe("WorkStartThreadInput", () => {
  const decode = Schema.decodeUnknownSync(WorkStartThreadInput);

  it("defaults to implement mode without forcing a second thread", () => {
    const input = { ref: { sourceId: uuid, itemId: "fd-7k3qa2" }, creationSource: "web" };
    expect(decode(input)).toEqual({ ...input, mode: "implement", force: false });
  });

  it("rejects a creation source only the server may claim", () => {
    const ref = { sourceId: uuid, itemId: "fd-7k3qa2" };
    expect(() => decode({ ref, creationSource: "mcp" })).toThrow();
  });
});

describe("WorkError", () => {
  const decodeReason = Schema.decodeUnknownSync(WorkErrorReason);
  const decodeError = Schema.decodeSync(WorkError);

  it("reads a reason from a newer server as unavailable", () => {
    expect(decodeReason("stale")).toBe("stale");
    expect(decodeReason("teapot")).toBe("unavailable");
  });

  it("decodes Work errors from the wire with their transition candidates", () => {
    const error = decodeError({
      _tag: "WorkError",
      reason: "conflict",
      message: "Pick a transition.",
      candidates: [{ id: "31", name: "Done", to: "done", toName: "Done", requiresFields: false }],
    });
    expect(error).toBeInstanceOf(WorkError);
    expect(error.reason).toBe("conflict");
    expect(error.candidates?.[0]?.to).toBe("done");
  });
});

const decodeSaveInput = Schema.decodeUnknownOption(WorkSourceSaveInput);

describe("WorkSourceSaveInput", () => {
  const base = {
    projectId: "project-1",
    label: "Jira",
    config: {
      kind: "jira",
      siteUrl: "https://acme.atlassian.net",
      projectKey: "ONE",
      email: "me@acme.test",
    },
  };

  it("takes a new token or a clear, not both", () => {
    expect(decodeSaveInput({ ...base, apiToken: "token" })._tag).toBe("Some");
    expect(decodeSaveInput({ ...base, credential: "clear" })._tag).toBe("Some");
    expect(decodeSaveInput({ ...base, apiToken: "token", credential: "clear" })._tag).toBe("None");
  });
});

describe("WorkThreadLink", () => {
  const decode = Schema.decodeUnknownSync(WorkThreadLink);
  const link = {
    ref: { sourceId: uuid, itemId: "fd-abc123" },
    threadId: "thread-1",
    source: "started",
    linkedAt: "2026-10-20T09:15:00.000Z",
    snapshot: {
      key: "fd-abc123",
      title: "Ship",
      status: "todo",
      url: null,
      revision: "r",
      autoStarted: false,
    },
    run: null,
  };

  it("reads a link without an origin unchanged", () => {
    const decoded = decode(link);
    expect(decoded).toEqual(link);
    expect("origin" in decoded).toBe(false);
  });

  it("reads a Factory origin", () => {
    expect(decode({ ...link, origin: "factory" }).origin).toBe("factory");
  });

  it("reads an origin from a newer server as absent instead of failing the link", () => {
    const decoded = decode({ ...link, origin: "someday" });
    expect(decoded.origin).toBeUndefined();
    expect(decoded).toEqual(link);
  });

  it("reads a stored link with or without a scope baseline", () => {
    expect("scopeFingerprint" in decode(link).snapshot).toBe(false);
    const baselined = { ...link, snapshot: { ...link.snapshot, scopeFingerprint: "a" } };
    expect(decode(baselined).snapshot.scopeFingerprint).toBe("a");
  });

  it("reads a run stored before results were recorded, and one with a result", () => {
    const run = { status: "completed", at: "2026-11-28T10:00:00.000Z" };
    const stored = decode({ ...link, run });
    expect(stored.run).toEqual(run);
    expect(stored.run !== null && "result" in stored.run).toBe(false);

    const claimed = { claimedAt: "2026-11-28T10:00:01.000Z" };
    expect(decode({ ...link, run: { ...run, result: claimed } }).run?.result).toEqual(claimed);
    const posted = {
      ...claimed,
      postedAt: "2026-11-28T10:00:02.000Z",
      pullRequestNumber: 12,
      pullRequestComment: { claimedAt: "2026-11-28T11:00:00.000Z", pullRequestNumber: 14 },
    };
    const encode = Schema.encodeSync(WorkThreadLink);
    expect(encode(decode({ ...link, run: { ...run, result: posted } })).run?.result).toEqual(
      posted,
    );
  });

  it("reads a result this build cannot read as absent instead of failing the link", () => {
    const run = { status: "failed", at: "2026-11-28T10:00:00.000Z" };
    const decoded = decode({ ...link, run: { ...run, result: { claimedAt: 7 } } });
    expect(decoded.run?.result).toBeUndefined();
    expect(decoded.run?.status).toBe("failed");
  });
});

describe("workItemScopeChanged", () => {
  const linked = (scopeFingerprint?: string) => ({
    snapshot: scopeFingerprint === undefined ? {} : { scopeFingerprint },
  });

  it("compares fingerprints, whatever the revisions say", () => {
    expect(workItemScopeChanged(linked("a"), { scopeFingerprint: "a" })).toBe(false);
    expect(workItemScopeChanged(linked("a"), { scopeFingerprint: "b" })).toBe(true);
  });

  it("claims no change without both fingerprints", () => {
    expect(workItemScopeChanged(linked(), { scopeFingerprint: "b" })).toBe(false);
    expect(workItemScopeChanged(linked("a"), {})).toBe(false);
    expect(workItemScopeChanged(linked(), {})).toBe(false);
  });
});

describe("WorkItemDetail", () => {
  it("keeps the scope fingerprint optional, so an older server's item still reads", () => {
    const decode = Schema.decodeUnknownSync(WorkItemDetail);
    const older = {
      ref: { sourceId: uuid, itemId: "fd-abc123" },
      kind: "markdown",
      key: "fd-abc123",
      title: "Ship",
      status: "todo",
      nativeStatus: null,
      blocked: false,
      priority: null,
      labels: [],
      assignee: null,
      parent: null,
      blockedBy: [],
      url: null,
      updatedAt: null,
      revision: "r",
      invalid: null,
      body: "",
      bodyTruncated: false,
      bodyFidelity: "exact",
      comments: [],
      commentsTruncated: false,
      children: [],
      blocking: [],
      links: [],
      transitions: [],
      capabilities: {
        create: true,
        statuses: [],
        fields: [],
        comments: "full",
        transitions: false,
        people: false,
      },
    };
    expect(decode(older).scopeFingerprint).toBeUndefined();
    expect(decode({ ...older, scopeFingerprint: "a" }).scopeFingerprint).toBe("a");
    expect(decode(older).held).toBeUndefined();
    expect(decode(older).capabilities.closeOnMerge).toBeUndefined();
    expect(
      decode({ ...older, capabilities: { ...older.capabilities, closeOnMerge: true } }).capabilities
        .closeOnMerge,
    ).toBe(true);
  });

  it("reads a held result, and one from a newer server without dropping the hold", () => {
    const decode = Schema.decodeUnknownSync(WorkItemSummary);
    const item = {
      ref: { sourceId: uuid, itemId: "fd-abc123" },
      kind: "markdown",
      key: "fd-abc123",
      title: "Ship",
      status: "todo",
      nativeStatus: null,
      blocked: false,
      priority: null,
      labels: [],
      assignee: null,
      parent: null,
      blockedBy: [],
      url: null,
      updatedAt: null,
      revision: "r",
      invalid: null,
    };
    const at = "2026-11-28T10:00:00.000Z";
    const held = { ended: "delivery", outcome: "finished", at, pullRequestNumber: 12 };
    expect(decode({ ...item, held }).held).toEqual(held);
    expect(decode({ ...item, held: { ended: "review", outcome: "superseded", at } }).held).toEqual({
      ended: "thread",
      outcome: "stopped",
      at,
    });
    expect(decode({ ...item, held: { outcome: "finished" } }).held).toBeUndefined();
  });
});

describe("WorkTimeTracking", () => {
  const decode = Schema.decodeUnknownSync(WorkTimeTracking);
  const older = {
    originalEstimate: null,
    originalEstimateSeconds: null,
    timeSpent: "1h",
    timeSpentSeconds: 3600,
    remaining: null,
    remainingSeconds: null,
    logs: [],
    logsTruncated: false,
  };

  it("reads an older server's time, which has no totals per person", () => {
    const read = decode(older);
    expect(read.people).toBeUndefined();
    expect(read.peopleLatest).toBeUndefined();
    expect(read.timeSpentSeconds).toBe(3600);
  });

  it("reads totals per person and how many logs they cover", () => {
    const people = [
      { person: { id: "a", label: "Ann" }, seconds: 3600, logs: 4, mine: false },
      { person: null, seconds: 900, logs: 1, mine: true },
    ];
    const read = decode({ ...older, people, peopleLatest: 1000 });
    expect(read.people).toEqual(people);
    expect(read.peopleLatest).toBe(1000);
  });
});

const decodeListResult = Schema.decodeUnknownSync(WorkListResult);
const decodeLinksResult = Schema.decodeUnknownSync(WorkLinksResult);

describe("payloads from a newer server", () => {
  const ref = { sourceId: uuid, itemId: "fd-abc123" };

  it("reads unknown item statuses and priorities without dropping the item", () => {
    const item = {
      ref,
      kind: "markdown",
      key: "fd-abc123",
      title: "Ship",
      status: "triage",
      nativeStatus: null,
      blocked: false,
      priority: "urgent",
      labels: [],
      assignee: null,
      parent: null,
      blockedBy: [],
      url: null,
      updatedAt: null,
      revision: "r",
      invalid: null,
    };
    const { items } = decodeListResult({
      items: [item],
      nextCursor: null,
      stale: false,
    });
    expect(items.map((entry) => [entry.status, entry.priority])).toEqual([["unknown", null]]);

    // An item of a source kind this build does not know is left out; its page still reads. A
    // Sentry issue's facts in a shape this build cannot read are absent, and the issue stays.
    const facts = { culprit: null, level: "error", events: 3, users: 1, firstSeen: null };
    const page = decodeListResult({
      items: [
        { ...item, kind: "linear" },
        { ...item, kind: "sentry", sentry: facts },
        { ...item, kind: "sentry", sentry: { ...facts, events: "many" } },
      ],
      nextCursor: "next",
      stale: false,
    });
    expect(page.items.map((entry) => [entry.kind, entry.sentry])).toEqual([
      ["sentry", facts],
      ["sentry", undefined],
    ]);
    expect(page.nextCursor).toBe("next");
  });

  it("keeps a link whose thread mode this build does not know", () => {
    const link = (mode: string) => ({
      ref,
      threadId: "thread-1",
      source: "started",
      linkedAt: "2026-10-20T09:15:00.000Z",
      snapshot: {
        key: "fd-abc123",
        title: "Ship",
        status: "todo",
        url: null,
        revision: "r",
        mode,
        autoStarted: false,
      },
      run: null,
    });
    const { links } = decodeLinksResult({
      links: [link("review"), link("scope")],
      truncated: false,
    });
    expect(links.map((entry) => entry.snapshot.mode ?? null)).toEqual([null, "scope"]);
  });
});

// What a client built before the SonarQube backlog decodes with: the same shapes without it.
const OlderKind = Schema.Literals(["markdown", "github", "jira", "sentry"]);
const OlderSource = Schema.Struct({
  ...WorkSource.fields,
  kind: OlderKind,
  config: Schema.Union([
    WorkMarkdownSourceConfig,
    WorkGitHubSourceConfig,
    WorkJiraSourceConfig,
    WorkSentrySourceConfig,
  ]),
});
const OlderItem = Schema.Struct({ ...WorkItemSummary.fields, kind: OlderKind });
const decodeOlderSources = Schema.decodeUnknownSync(ForwardCompatibleArray(OlderSource));
const decodeOlderItems = Schema.decodeUnknownSync(ForwardCompatibleArray(OlderItem));
const decodeOlderKinds = Schema.decodeUnknownSync(ForwardCompatibleArray(OlderKind));
const decodeSources = Schema.decodeUnknownSync(WorkSourceList);
const decodeConfig = Schema.decodeUnknownSync(WorkSourceConfig);
const decodeSetStatus = Schema.decodeUnknownSync(WorkSetStatusInput);

describe("the SonarQube backlog kind", () => {
  const backlog = {
    sourceId: "0b9d7f8e-1c2a-4e5b-9a7d-3f6e8c1b2a40",
    projectId: "project-1",
    kind: "code-quality",
    identity: "sonarqube:severity=BLOCKER,HIGH",
    label: "SonarQube backlog",
    config: { kind: "code-quality", severities: ["BLOCKER", "HIGH"] },
    state: "active",
    version: 1,
    credential: { configured: false },
    capabilities: {
      create: false,
      statuses: ["todo", "cancelled"],
      fields: [],
      comments: "add",
      transitions: false,
      people: false,
    },
    health: { status: "ok" },
    updatedAt: "2026-10-20T09:15:00.000Z",
  };
  const tasks = {
    ...backlog,
    sourceId: uuid,
    kind: "markdown",
    identity: ".foredeck/work",
    config: { kind: "markdown", directory: ".foredeck/work", autoStart: true },
  };
  const item = {
    ref: { sourceId: backlog.sourceId, itemId: "cq-3f9a0c1d2e4b5a6978695a4b" },
    kind: "code-quality",
    key: "java:S2068 Login.java",
    title: "Credentials should not be hard-coded in src/auth/Login.java",
    status: "todo",
    nativeStatus: null,
    blocked: false,
    priority: "high",
    labels: ["security"],
    assignee: null,
    parent: null,
    blockedBy: [],
    url: null,
    updatedAt: null,
    revision: "r",
    invalid: null,
  };

  it("reads a backlog source, with every filter it leaves out matching all", () => {
    const [decoded] = decodeSources({ sources: [backlog] }).sources;
    expect(decoded?.config).toEqual({
      kind: "code-quality",
      severities: ["BLOCKER", "HIGH"],
      softwareQualities: [],
      ruleKeys: [],
    });
    expect(() => decodeConfig({ kind: "code-quality", severities: ["URGENT"] })).toThrow();
  });

  it("is left out by an older client, which still reads everything else", () => {
    const sources = decodeOlderSources([backlog, tasks]);
    expect(sources.map((source) => source.kind)).toEqual(["markdown"]);

    const items = decodeOlderItems([
      item,
      { ...item, kind: "markdown", ref: { sourceId: uuid, itemId: "fd-abc123" } },
    ]);
    expect(items.map((entry) => entry.ref.itemId)).toEqual(["fd-abc123"]);

    const advertised: unknown = WORK_MANAGEMENT_CAPABILITY.sourceKinds;
    expect(decodeOlderKinds(advertised)).toEqual(["markdown", "github", "jira", "sentry"]);
  });

  it("carries the reason an accepted item needs on a status change", () => {
    const input: unknown = { ref: item.ref, status: "cancelled", reason: "Test fixture." };
    expect(decodeSetStatus(input).reason).toBe("Test fixture.");
  });
});

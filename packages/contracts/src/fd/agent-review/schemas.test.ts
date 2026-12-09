import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  AGENT_REVIEW_CHECK_COMMANDS_MAX_LENGTH,
  AGENT_REVIEW_CHECK_NAME_MAX_LENGTH,
  AGENT_REVIEW_CHECK_NOTE_MAX_LENGTH,
  AGENT_REVIEW_CHECKS_MAX,
  AGENT_REVIEW_CONCERN_BODY_MAX_LENGTH,
  AGENT_REVIEW_CONCERNS_MAX,
  AGENT_REVIEW_INSTRUCTIONS_MAX_LENGTH,
  AGENT_REVIEW_NOT_VERIFIED_MAX,
  AGENT_REVIEW_NOT_VERIFIED_MAX_LENGTH,
  AGENT_REVIEW_PATH_MAX_LENGTH,
  AGENT_REVIEW_SUGGESTED_FIX_MAX_LENGTH,
  AGENT_REVIEW_SUMMARY_MAX_LENGTH,
  AGENT_REVIEW_URL_MAX_LENGTH,
  AgentReviewEditInput,
  AgentReviewPostInput,
  AgentReviewProposal,
  AgentReviewSettings,
} from "./index.ts";

const decodeProposal = Schema.decodeUnknownSync(AgentReviewProposal);
const encodeProposal = Schema.encodeSync(AgentReviewProposal);
const decodeSettings = Schema.decodeUnknownSync(AgentReviewSettings);

const concern = {
  id: "c1",
  severity: "blocking",
  file: "apps/server/src/ws.ts",
  line: 42,
  side: "right",
  body: "The handler drops the error.",
  suggestedFix: "Map it to the wire error.",
  state: { type: "proposed" },
};

const proposal = {
  id: "r1",
  threadId: "thread-1",
  pullRequest: {
    environmentId: "env-1",
    projectId: "project-1",
    repository: "acme/web",
    number: 7,
    headSha: "0123456789abcdef0123456789abcdef01234567",
  },
  verdict: "request-changes",
  summary: "One blocking concern.",
  checks: [
    { name: "vp run typecheck", result: "passed", note: "" },
    { name: "vp test run", result: "failed", note: "2 failures in ws.test.ts" },
    { name: "e2e", result: "not-run", note: "Needs a browser." },
  ],
  notVerified: ["Mobile layout"],
  concerns: [
    concern,
    {
      ...concern,
      id: "c2",
      severity: "should-fix",
      line: null,
      side: "left",
      state: { type: "discarded" },
    },
    {
      ...concern,
      id: "c3",
      severity: "nit",
      state: { type: "posted", url: "https://gitlab.example/acme/web/-/merge_requests/7#note_1" },
    },
    { ...concern, id: "c4", state: { type: "fixing", threadId: "thread-2" } },
    { ...concern, id: "c5", state: { type: "fixed", commit: "abc1234" } },
  ],
  revision: 3,
  state: "open",
  createdAt: "2026-12-09T10:00:00.000Z",
  updatedAt: "2026-12-09T10:05:00.000Z",
};

const withConcern = (patch: Record<string, unknown>) => ({
  ...proposal,
  concerns: [{ ...concern, ...patch }],
});

describe("AgentReviewProposal", () => {
  it("round-trips a full proposal, every concern state included", () => {
    expect(encodeProposal(decodeProposal(proposal))).toEqual(proposal);
  });

  it("keeps a concern without a suggested fix", () => {
    const { suggestedFix: _, ...bare } = concern;
    expect(decodeProposal({ ...proposal, concerns: [bare] }).concerns[0]).not.toHaveProperty(
      "suggestedFix",
    );
  });

  const text = (length: number) => "x".repeat(length);
  const list = <A>(length: number, make: (index: number) => A) =>
    Array.from({ length }, (_, index) => make(index));

  it.each([
    [
      "summary",
      AGENT_REVIEW_SUMMARY_MAX_LENGTH,
      (n: number) => ({ ...proposal, summary: text(n) }),
    ],
    [
      "checks",
      AGENT_REVIEW_CHECKS_MAX,
      (n: number) => ({ ...proposal, checks: list(n, () => proposal.checks[0]) }),
    ],
    [
      "check name",
      AGENT_REVIEW_CHECK_NAME_MAX_LENGTH,
      (n: number) => ({ ...proposal, checks: [{ ...proposal.checks[0], name: text(n) }] }),
    ],
    [
      "check note",
      AGENT_REVIEW_CHECK_NOTE_MAX_LENGTH,
      (n: number) => ({ ...proposal, checks: [{ ...proposal.checks[0], note: text(n) }] }),
    ],
    [
      "not verified list",
      AGENT_REVIEW_NOT_VERIFIED_MAX,
      (n: number) => ({ ...proposal, notVerified: list(n, () => "x") }),
    ],
    [
      "not verified entry",
      AGENT_REVIEW_NOT_VERIFIED_MAX_LENGTH,
      (n: number) => ({ ...proposal, notVerified: [text(n)] }),
    ],
    [
      "concerns",
      AGENT_REVIEW_CONCERNS_MAX,
      (n: number) => ({
        ...proposal,
        concerns: list(n, (index) => ({ ...concern, id: `c${index}` })),
      }),
    ],
    [
      "concern body",
      AGENT_REVIEW_CONCERN_BODY_MAX_LENGTH,
      (n: number) => withConcern({ body: text(n) }),
    ],
    [
      "suggested fix",
      AGENT_REVIEW_SUGGESTED_FIX_MAX_LENGTH,
      (n: number) => withConcern({ suggestedFix: text(n) }),
    ],
    ["file", AGENT_REVIEW_PATH_MAX_LENGTH, (n: number) => withConcern({ file: text(n) })],
    [
      "posted URL",
      AGENT_REVIEW_URL_MAX_LENGTH,
      (n: number) => withConcern({ state: { type: "posted", url: text(n) } }),
    ],
    ["concern id", 64, (n: number) => withConcern({ id: text(n) })],
    ["fixed commit", 64, (n: number) => withConcern({ state: { type: "fixed", commit: text(n) } })],
  ] as const)("bounds the %s at %i", (_, max, build) => {
    expect(() => decodeProposal(build(max))).not.toThrow();
    expect(() => decodeProposal(build(max + 1))).toThrow();
  });

  it("rejects an unknown concern state", () => {
    expect(() => decodeProposal(withConcern({ state: { type: "resolved" } }))).toThrow();
    expect(() => decodeProposal(withConcern({ state: { type: "posted" } }))).toThrow();
  });

  it("rejects an unknown severity, check result and verdict", () => {
    expect(() => decodeProposal(withConcern({ severity: "high" }))).toThrow();
    expect(() =>
      decodeProposal({ ...proposal, checks: [{ ...proposal.checks[0], result: "skipped" }] }),
    ).toThrow();
    expect(() => decodeProposal({ ...proposal, verdict: "reject" })).toThrow();
  });
});

describe("Agent review writes", () => {
  it("edit a concern, the summary or the verdict, each bounded like the proposal", () => {
    const decodeEdit = Schema.decodeUnknownSync(AgentReviewEditInput);
    const { state: _, ...edit } = concern;
    expect(
      decodeEdit({
        proposalId: "r1",
        expectedRevision: 3,
        concern: { ...edit, suggestedFix: null },
      }).concern?.suggestedFix,
    ).toBeNull();
    expect(() =>
      decodeEdit({
        proposalId: "r1",
        expectedRevision: 3,
        summary: "s".repeat(AGENT_REVIEW_SUMMARY_MAX_LENGTH + 1),
      }),
    ).toThrow();
  });

  it("post at least one and at most every concern", () => {
    const decodePost = Schema.decodeUnknownSync(AgentReviewPostInput);
    expect(() => decodePost({ proposalId: "r1", expectedRevision: 0, concernIds: [] })).toThrow();
    expect(() =>
      decodePost({
        proposalId: "r1",
        expectedRevision: 0,
        concernIds: Array.from({ length: AGENT_REVIEW_CONCERNS_MAX + 1 }, (_, i) => `c${i}`),
      }),
    ).toThrow();
  });
});

describe("AgentReviewSettings", () => {
  it("decodes an absent value to the defaults", () => {
    expect(decodeSettings({})).toEqual({
      modelSelection: null,
      instructions: "",
      checkCommands: "",
      blockingSeverities: ["blocking"],
    });
  });

  it("keeps stored fields and defaults only the missing ones", () => {
    expect(
      decodeSettings({
        instructions: "Read-only.",
        blockingSeverities: ["blocking", "should-fix"],
      }),
    ).toEqual({
      modelSelection: null,
      instructions: "Read-only.",
      checkCommands: "",
      blockingSeverities: ["blocking", "should-fix"],
    });
    expect(decodeSettings({ blockingSeverities: [] }).blockingSeverities).toEqual([]);
  });

  it("bounds the instructions and the check commands", () => {
    expect(() =>
      decodeSettings({ instructions: "i".repeat(AGENT_REVIEW_INSTRUCTIONS_MAX_LENGTH + 1) }),
    ).toThrow();
    expect(() =>
      decodeSettings({ checkCommands: "c".repeat(AGENT_REVIEW_CHECK_COMMANDS_MAX_LENGTH + 1) }),
    ).toThrow();
    expect(() => decodeSettings({ blockingSeverities: ["high"] })).toThrow();
  });
});

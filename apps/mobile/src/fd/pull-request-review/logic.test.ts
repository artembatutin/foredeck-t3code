import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type AgentReviewConcern,
  AgentReviewConcernId,
  type AgentReviewProposal,
  AgentReviewProposalId,
} from "@t3tools/contracts/fd/agent-review";
import { describe, expect, it } from "vite-plus/test";

import { proposalFixRunning } from "./logic";

const concern = (id: string, over: Partial<AgentReviewConcern> = {}): AgentReviewConcern => ({
  id: AgentReviewConcernId.make(id),
  severity: "should-fix",
  file: "src/a.ts",
  line: 10,
  side: "right",
  body: `First line of ${id}\nMore detail`,
  state: { type: "proposed" },
  ...over,
});

const proposal = (
  concerns: ReadonlyArray<AgentReviewConcern>,
  over: Partial<AgentReviewProposal> = {},
): AgentReviewProposal => ({
  id: AgentReviewProposalId.make("r1"),
  threadId: ThreadId.make("thread-1"),
  pullRequest: {
    environmentId: EnvironmentId.make("env-1"),
    projectId: ProjectId.make("project-1"),
    repository: "group/app",
    number: 12,
    headSha: "aaaaaaa1111",
  },
  verdict: "request-changes",
  summary: "Two problems.",
  checks: [],
  notVerified: [],
  concerns,
  revision: 3,
  state: "open",
  createdAt: "2026-12-09T00:00:00.000Z",
  updatedAt: "2026-12-09T00:00:00.000Z",
  ...over,
});

describe("proposalFixRunning", () => {
  const fixing = concern("b", { state: { type: "fixing", threadId: ThreadId.make("fix-1") } });

  it("polls only an open review with a concern a fix thread is still on", () => {
    expect(proposalFixRunning({ proposal: null })).toBe(false);
    expect(proposalFixRunning({ proposal: proposal([fixing], { state: "closed" }) })).toBe(false);
    expect(proposalFixRunning({ proposal: proposal([concern("a")]) })).toBe(false);
    expect(proposalFixRunning({ proposal: proposal([concern("a"), fixing]) })).toBe(true);
  });
});

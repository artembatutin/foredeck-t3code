import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import {
  type AgentReviewConcern,
  AgentReviewConcernId,
  type AgentReviewProposal,
  AgentReviewProposalId,
} from "@t3tools/contracts/fd/agent-review";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const world = vi.hoisted(() => ({
  alert: vi.fn(),
  setDiscarded: vi.fn(),
  post: vi.fn(),
  fix: vi.fn(),
  reviewAgain: vi.fn(),
  openDetail: vi.fn(),
  openUrl: vi.fn(),
  writable: true,
  proposal: null as unknown,
  detail: null as unknown,
}));

vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Pressable: ({
    children,
    accessibilityLabel,
    accessibilityState,
    onPress,
  }: {
    children?: ReactNode;
    accessibilityLabel?: string;
    accessibilityState?: { checked?: boolean };
    onPress: () => void;
  }) => (
    <button
      aria-label={accessibilityLabel}
      aria-checked={accessibilityState?.checked}
      onClick={onPress}
    >
      {children}
    </button>
  ),
  Alert: { alert: world.alert },
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ goBack: vi.fn() }),
}));
vi.mock("../../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({
    label,
    disabled,
    onPress,
  }: {
    label: string;
    disabled?: boolean;
    onPress: () => void;
  }) => (
    <button aria-label={label} disabled={disabled} onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("../../components/ui/ErrorBanner", () => ({
  ErrorBanner: ({ message }: { message: string }) => <p role="alert">{message}</p>,
}));
vi.mock("../../components/ui/FitSheet", () => ({
  FitSheet: ({
    header,
    footer,
    children,
  }: {
    header?: ReactNode;
    footer?: ReactNode;
    children?: ReactNode;
  }) => (
    <div>
      {header}
      {children}
      <footer>{footer}</footer>
    </div>
  ),
}));
vi.mock("../../components/ui/SheetHeader", () => ({
  SheetHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}));
vi.mock("../../components/ui/ListSection", () => ({
  ListSection: ({ title, children }: { title?: string; children?: ReactNode }) => (
    <section aria-label={title}>{children}</section>
  ),
}));
vi.mock("../../components/ui/Notice", () => ({
  Notice: ({ message }: { message: string }) => <p role="status">{message}</p>,
}));
vi.mock("../../features/layout/useOpenWorkspaceDetail", () => ({
  useOpenWorkspaceDetail: () => world.openDetail,
}));
vi.mock("../../lib/openExternalUrl", () => ({ tryOpenExternalUrl: world.openUrl }));
vi.mock("../../state/pull-requests", () => ({
  composerPullRequests: { detail: (request: object) => ({ detail: request }) },
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (request: { detail?: object }) => ({
    data: request.detail === undefined ? { proposal: world.proposal } : world.detail,
    error: null,
  }),
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: "setDiscarded" | "post" | "fix") => world[command],
}));
vi.mock("./state", () => ({
  agentReviewCommands: {
    start: "start",
    setDiscarded: "setDiscarded",
    post: "post",
    fix: "fix",
  },
  agentReviewEnvironment: { proposal: (request: object) => request },
  useAgentReviewWritable: () => world.writable,
}));
vi.mock("./useReviewWithAgent", () => ({
  useStartReview: () => ({ starting: false, start: world.reviewAgain }),
}));

import { AgentReviewSheet } from "./AgentReviewSheet";

const environmentId = EnvironmentId.make("env-a");
const threadId = ThreadId.make("thread-a");
const projectId = ProjectId.make("project-a");
const reviewedHead = "abcdef1234567890";

const concern = (
  id: string,
  line: number,
  state: AgentReviewConcern["state"] = { type: "proposed" },
): AgentReviewConcern => ({
  id: AgentReviewConcernId.make(id),
  severity: "should-fix",
  file: `src/${id}.ts`,
  line,
  side: "right",
  body: `Concern ${id}`,
  state,
});

const proposalOf = (
  concerns: ReadonlyArray<AgentReviewConcern>,
  revision = 1,
): AgentReviewProposal => ({
  id: AgentReviewProposalId.make("review-a"),
  threadId,
  pullRequest: {
    environmentId,
    projectId,
    repository: "group/app",
    number: 12,
    headSha: reviewedHead,
  },
  verdict: "request-changes",
  summary: "Two concerns need a look.",
  checks: [
    { name: "vp run typecheck", result: "passed", note: "" },
    { name: "vp test run", result: "failed", note: "2 failures" },
  ],
  notVerified: ["The iOS build"],
  concerns,
  revision,
  state: "open",
  createdAt: "2026-12-09T00:00:00.000Z",
  updatedAt: "2026-12-09T00:00:00.000Z",
});

const written = (proposal: AgentReviewProposal) => ({
  _tag: "Success",
  value: { proposal, stale: false },
});

let root: Root;
let container: HTMLElement;

const render = () =>
  act(() => root.render(<AgentReviewSheet route={{ params: { environmentId, threadId } }} />));
const button = (label: string) =>
  container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  world.writable = true;
  world.detail = { provider: "gitlab", headSha: reviewedHead, author: null };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("the agent review sheet", () => {
  it("renders each concern state, the checks and what was not verified", () => {
    world.proposal = proposalOf([
      concern("a", 1),
      concern("b", 2, { type: "discarded" }),
      concern("c", 3, {
        type: "posted",
        url: "https://gitlab.example.com/group/app/-/merge_requests/12#note_1",
      }),
      concern("d", 4, { type: "fixing", threadId: ThreadId.make("thread-fix") }),
      concern("e", 5, { type: "fixed", commit: "0123456789abcdef" }),
    ]);
    render();
    expect(container.querySelector("h1")?.textContent).toBe("Agent review · 5");
    expect(button("Include src/a.ts:1")?.getAttribute("aria-checked")).toBe("true");
    expect(button("Discard src/a.ts:1")).not.toBeNull();
    expect(button("Include src/b.ts:2")).toBeNull();
    expect(button("Restore src/b.ts:2")).not.toBeNull();
    expect(container.textContent).toContain("Discarded");
    for (const id of ["c", "d", "e"]) {
      expect(button(`Include src/${id}.ts:${id.charCodeAt(0) - 96}`)).toBeNull();
      expect(button(`Discard src/${id}.ts:${id.charCodeAt(0) - 96}`)).toBeNull();
    }
    act(() => button("Open the posted comment on src/c.ts:3")!.click());
    expect(world.openUrl).toHaveBeenCalledWith(
      "https://gitlab.example.com/group/app/-/merge_requests/12#note_1",
      "pull-request",
    );
    expect(container.textContent).toContain("Fixing");
    expect(container.textContent).toContain("Fixed in 0123456");
    const checks = container.querySelector('section[aria-label="Checks"]')?.textContent;
    expect(checks).toContain("vp run typecheck passed");
    expect(checks).toContain("vp test run failed");
    expect(checks).toContain("2 failures");
    expect(container.querySelector('section[aria-label="Not verified"]')?.textContent).toBe(
      "The iOS build",
    );
    expect(button("Review again")).toBeNull();
  });

  it("discards a concern and restores it", async () => {
    world.proposal = proposalOf([concern("a", 1)]);
    world.setDiscarded
      .mockResolvedValueOnce(written(proposalOf([concern("a", 1, { type: "discarded" })], 2)))
      .mockResolvedValueOnce(written(proposalOf([concern("a", 1)], 3)));
    render();
    await act(async () => button("Discard src/a.ts:1")!.click());
    expect(world.setDiscarded).toHaveBeenLastCalledWith({
      environmentId,
      input: {
        proposalId: "review-a",
        expectedRevision: 1,
        concernIds: ["a"],
        discarded: true,
      },
    });
    expect(button("Discard src/a.ts:1")).toBeNull();
    expect(button("Include src/a.ts:1")).toBeNull();
    await act(async () => button("Restore src/a.ts:1")!.click());
    expect(world.setDiscarded).toHaveBeenLastCalledWith({
      environmentId,
      input: {
        proposalId: "review-a",
        expectedRevision: 2,
        concernIds: ["a"],
        discarded: false,
      },
    });
    expect(button("Discard src/a.ts:1")).not.toBeNull();
    expect(button("Include src/a.ts:1")?.getAttribute("aria-checked")).toBe("true");
  });

  it("posts only the ticked concerns, and only after confirming", async () => {
    world.proposal = proposalOf([concern("a", 1), concern("b", 2), concern("c", 3)]);
    world.post.mockResolvedValue(
      written(
        proposalOf(
          [
            concern("a", 1, { type: "posted", url: "https://gitlab.example.com/note_a" }),
            concern("b", 2),
            concern("c", 3, { type: "posted", url: "https://gitlab.example.com/note_c" }),
          ],
          2,
        ),
      ),
    );
    render();
    act(() => button("Include src/b.ts:2")!.click());
    expect(button("Include src/b.ts:2")?.getAttribute("aria-checked")).toBe("false");
    act(() => button("Post 2 to MR")!.click());
    expect(world.post).not.toHaveBeenCalled();
    expect(world.alert).toHaveBeenCalledTimes(1);
    const [title, , choices] = world.alert.mock.calls[0] as [
      string,
      string,
      ReadonlyArray<{ text: string; onPress?: () => void }>,
    ];
    expect(title).toBe("Post the ticked concerns to the MR?");
    await act(async () => choices.find((choice) => choice.text === "Post")!.onPress!());
    expect(world.post).toHaveBeenCalledWith({
      environmentId,
      input: { proposalId: "review-a", expectedRevision: 1, concernIds: ["a", "c"] },
    });
    expect(button("Open the posted comment on src/a.ts:1")).not.toBeNull();
    expect(button("Open the posted comment on src/c.ts:3")).not.toBeNull();
    expect(button("Include src/b.ts:2")?.getAttribute("aria-checked")).toBe("false");
  });

  it("posts nothing when the confirmation is cancelled", () => {
    world.proposal = proposalOf([concern("a", 1)]);
    render();
    act(() => button("Post 1 to MR")!.click());
    const choices = world.alert.mock.calls[0]?.[2] as ReadonlyArray<{ style?: string }>;
    expect(choices.find((choice) => choice.style === "cancel")).toBeDefined();
    expect(world.post).not.toHaveBeenCalled();
  });

  it("says when the review is out of date and offers Review again", () => {
    world.proposal = proposalOf([concern("a", 1)]);
    world.detail = { provider: "gitlab", headSha: "fedcba9876543210", author: null };
    render();
    expect(container.querySelector('[role="status"]')?.textContent).toBe(
      "New commits were pushed since this review.",
    );
    act(() => button("Review again")!.click());
    expect(world.reviewAgain).toHaveBeenCalledWith({
      environmentId,
      projectId,
      repository: "group/app",
      number: 12,
    });
  });
});

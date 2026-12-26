/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type AgentReviewConcern,
  AgentReviewConcernId,
  type AgentReviewProposal,
  AgentReviewProposalId,
} from "@t3tools/contracts/fd/agent-review";
import * as Cause from "effect/Cause";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const world = vi.hoisted(() => ({
  alert: vi.fn(),
  setDiscarded: vi.fn(),
  post: vi.fn(),
  fix: vi.fn(),
  close: vi.fn(),
  goBack: vi.fn(),
  denied: new Set<string>(),
  reviewAgain: vi.fn(),
  openDetail: vi.fn(),
  openUrl: vi.fn(),
  writable: true,
  proposal: null as unknown,
  detail: null as unknown,
  reviewRead: { error: null as string | null, isPending: false, data: true, refresh: vi.fn() },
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
  useNavigation: () => ({ goBack: world.goBack }),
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
    loading,
    onPress,
  }: {
    label: string;
    disabled?: boolean;
    loading?: boolean;
    onPress: () => void;
  }) => (
    <button aria-label={label} disabled={disabled || loading} onClick={onPress}>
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
  useEnvironmentQuery: (request: { detail?: object }) =>
    request.detail === undefined
      ? {
          data: world.reviewRead.data ? { proposal: world.proposal } : null,
          error: world.reviewRead.error,
          isPending: world.reviewRead.isPending,
          refresh: world.reviewRead.refresh,
        }
      : { data: world.detail, error: null },
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: "setDiscarded" | "post" | "fix" | "close") => world[command],
}));
vi.mock("./state", () => ({
  agentReviewCommands: {
    start: "start",
    setDiscarded: "setDiscarded",
    post: "post",
    fix: "fix",
    close: "close",
  },
  agentReviewEnvironment: { proposal: (request: object) => request },
  useAgentReviewWritable: (_environmentId: unknown, command: string) =>
    world.writable && !world.denied.has(command),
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

const closed = (proposal: AgentReviewProposal): AgentReviewProposal => ({
  ...proposal,
  revision: proposal.revision + 1,
  state: "closed",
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
  world.denied.clear();
  world.reviewRead = { error: null, isPending: false, data: true, refresh: vi.fn() };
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
  it("offers Try again under the error when the review could not load", () => {
    world.reviewRead = { error: "offline", isPending: false, data: false, refresh: vi.fn() };
    render();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Couldn't load the review: offline",
    );
    act(() => button("Try again")!.click());
    expect(world.reviewRead.refresh).toHaveBeenCalledTimes(1);
  });

  it("keeps the error and disables Try again while the read runs", () => {
    world.reviewRead = { error: "offline", isPending: true, data: false, refresh: vi.fn() };
    render();
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect(button("Try again")?.disabled).toBe(true);
    act(() => button("Try again")!.click());
    expect(world.reviewRead.refresh).not.toHaveBeenCalled();
  });

  it("offers no Try again while the review first loads", () => {
    world.reviewRead = { error: null, isPending: true, data: false, refresh: vi.fn() };
    render();
    expect(button("Try again")).toBeNull();
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("shows the empty note once a read finds no review", () => {
    world.proposal = null;
    render();
    expect(button("Try again")).toBeNull();
    expect(container.textContent).toContain(
      "The agent has not proposed a review in this thread yet.",
    );
  });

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

  it("closes a review with nothing ticked at once and dismisses the sheet", async () => {
    const proposal = proposalOf([
      concern("a", 1, { type: "posted", url: "https://gitlab.example.com/note_a" }),
      concern("b", 2, { type: "discarded" }),
    ]);
    world.proposal = proposal;
    world.close.mockResolvedValue({ _tag: "Success", value: closed(proposal) });
    render();
    await act(async () => button("Close")!.click());
    expect(world.alert).not.toHaveBeenCalled();
    expect(world.close).toHaveBeenCalledWith({
      environmentId,
      input: { proposalId: "review-a" },
    });
    expect(world.goBack).toHaveBeenCalledTimes(1);
  });

  it("asks before closing a review with ticked concerns neither posted nor fixed", async () => {
    const proposal = proposalOf([
      concern("a", 1),
      concern("b", 2, { type: "fixed", commit: "0123456789abcdef" }),
    ]);
    world.proposal = proposal;
    world.close.mockResolvedValue({ _tag: "Success", value: closed(proposal) });
    render();
    act(() => button("Close")!.click());
    expect(world.close).not.toHaveBeenCalled();
    expect(world.alert).toHaveBeenCalledTimes(1);
    const [title, body, choices] = world.alert.mock.calls[0] as [
      string,
      string,
      ReadonlyArray<{ text: string; style?: string; onPress?: () => void }>,
    ];
    expect(title).toBe("Close the review?");
    expect(body).toBe(
      "Some ticked concerns were neither posted nor fixed. Closing leaves them behind; you can review the pull request again.",
    );
    expect(choices.map((choice) => choice.text)).toEqual(["Keep the review", "Close"]);
    const keep = choices.find((choice) => choice.text === "Keep the review")!;
    expect(keep.style).toBe("cancel");
    keep.onPress?.();
    expect(world.close).not.toHaveBeenCalled();
    expect(world.goBack).not.toHaveBeenCalled();
    await act(async () => choices.find((choice) => choice.text === "Close")!.onPress!());
    expect(world.close).toHaveBeenCalledWith({
      environmentId,
      input: { proposalId: "review-a" },
    });
    expect(world.goBack).toHaveBeenCalledTimes(1);
  });

  it("closes at once when every proposed concern is unticked", async () => {
    const proposal = proposalOf([concern("a", 1)]);
    world.proposal = proposal;
    world.close.mockResolvedValue({ _tag: "Success", value: closed(proposal) });
    render();
    act(() => button("Include src/a.ts:1")!.click());
    await act(async () => button("Close")!.click());
    expect(world.alert).not.toHaveBeenCalled();
    expect(world.close).toHaveBeenCalledTimes(1);
  });

  it("disables the other actions while the close runs", async () => {
    let finish!: (result: unknown) => void;
    world.close.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    world.proposal = proposalOf([concern("a", 1), concern("b", 2)]);
    render();
    act(() => button("Include src/a.ts:1")!.click());
    act(() => button("Include src/b.ts:2")!.click());
    await act(async () => button("Close")!.click());
    expect(button("Close")?.disabled).toBe(true);
    expect(button("Post 0 to MR")?.disabled).toBe(true);
    expect(button("Fix 0 in a thread")?.disabled).toBe(true);
    expect(button("Discard src/a.ts:1")).toBeNull();
    await act(async () => finish({ _tag: "Success", value: closed(proposalOf([])) }));
  });

  it("keeps the sheet open with the server's message when the close is refused", async () => {
    world.proposal = proposalOf([]);
    world.close.mockResolvedValue({
      _tag: "Failure",
      cause: Cause.fail(new Error("This review was already closed.")),
    });
    render();
    await act(async () => button("Close")!.click());
    expect(world.goBack).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "This review was already closed.",
    );
    expect(button("Close")?.disabled).toBe(false);
  });

  it("offers no Close to a session that may not close, or on a closed review", () => {
    world.proposal = proposalOf([concern("a", 1)]);
    world.denied.add("close");
    render();
    expect(button("Close")).toBeNull();
    expect(button("Post 1 to MR")).not.toBeNull();
    world.denied.clear();
    world.proposal = closed(proposalOf([concern("a", 1)]));
    render();
    expect(button("Close")).toBeNull();
    world.proposal = proposalOf([concern("a", 1)]);
    render();
    expect(button("Close")).not.toBeNull();
  });
});

import type { ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type AgentReviewConcern,
  AgentReviewConcernId,
  type AgentReviewProposal,
  AgentReviewProposalId,
} from "@t3tools/contracts/fd/agent-review";

const mocks = vi.hoisted(() => ({
  proposal: null as unknown,
  detail: null as unknown,
  since: null as unknown,
  writable: true,
  commands: {
    edit: vi.fn(),
    setDiscarded: vi.fn(),
    post: vi.fn(),
    fix: vi.fn(),
    close: vi.fn(),
  },
  reviewAgain: vi.fn(),
  navigate: vi.fn(),
  openLink: vi.fn(),
}));

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  const sourceGT = await (await import("gt-react/testing")).getGT();
  const passthrough = ({ children }: { children?: unknown }) => children ?? null;
  return { ...gt, useGT: () => sourceGT, useMessages: () => gt.mSource, T: passthrough };
});
vi.mock("../../components/ui/button", () => ({
  Button: ({ render: _render, ...props }: { render?: unknown }) => <button {...props} />,
}));
vi.mock("../../components/ui/badge", () => ({
  Badge: ({ children, ...props }: { children?: ReactNode }) => (
    <span data-badge {...props}>
      {children}
    </span>
  ),
}));
vi.mock("../../components/ui/checkbox", () => ({
  Checkbox: ({
    onCheckedChange,
    checked,
    ...props
  }: {
    onCheckedChange: (checked: boolean) => void;
    checked: boolean;
  }) => (
    <input
      type="checkbox"
      checked={checked}
      onChange={() => onCheckedChange(!checked)}
      {...props}
    />
  ),
}));
vi.mock("../../components/ui/textarea", () => ({
  Textarea: (props: object) => <textarea {...props} />,
}));
vi.mock("../../components/ui/toggle", () => ({
  Toggle: ({
    pressed,
    onPressedChange,
    children,
  }: {
    pressed: boolean;
    onPressedChange: (pressed: boolean) => void;
    children?: ReactNode;
  }) => (
    <button type="button" aria-pressed={pressed} onClick={() => onPressedChange(!pressed)}>
      {children}
    </button>
  ),
}));
vi.mock("../../components/ui/alert", () => {
  const Pass = ({ children }: { children?: ReactNode }) => <div data-alert>{children}</div>;
  return { Alert: Pass, AlertAction: Pass, AlertDescription: Pass };
});
vi.mock("../../components/ui/alert-dialog", () => {
  const Pass = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    AlertDialog: ({ open, children }: { open: boolean; children?: ReactNode }) =>
      open ? <div data-dialog>{children}</div> : null,
    AlertDialogClose: Pass,
    AlertDialogDescription: Pass,
    AlertDialogFooter: Pass,
    AlertDialogHeader: Pass,
    AlertDialogPopup: Pass,
    AlertDialogTitle: Pass,
  };
});
vi.mock("../../browser/useOpenLink", () => ({ useOpenLink: () => mocks.openLink }));
vi.mock("../../state/entities", () => ({
  useProject: () => ({ id: "project-1", environmentId: "env-1" }),
  useThreadShell: () => ({
    runtime: { status: "idle", activeRunId: null },
    modelSelection: { instanceId: "claudeAgent", model: "sonnet" },
    runtimeMode: "full-access",
    interactionMode: "default",
  }),
}));
vi.mock("../../state/threads", () => ({ threadEnvironment: { startTurn: "startTurn" } }));
vi.mock("../../state/use-orchestration-command", () => ({
  useOrchestrationCommand: () => vi.fn(),
}));
vi.mock("../saved-prompts", () => ({
  useSavedPrompts: () => ({ prompts: [], openSettings: vi.fn() }),
}));
vi.mock("../../state/pullRequests", () => ({
  pullRequestEnvironment: { detail: () => ({ kind: "detail" }) },
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (atom: { kind: string } | null) => ({
    data: atom?.kind === "proposal" ? { proposal: mocks.proposal } : mocks.detail,
    error: null,
  }),
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: keyof typeof mocks.commands) => mocks.commands[command],
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }));
vi.mock("./useAgentReviewStart", () => ({
  useStartReview: () => ({ starting: false, start: mocks.reviewAgain }),
}));
vi.mock("./state", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    agentReviewCommands: {
      edit: "edit",
      setDiscarded: "setDiscarded",
      post: "post",
      fix: "fix",
      close: "close",
      start: "start",
    },
    agentReviewEnvironment: { proposal: () => ({ kind: "proposal" }) },
    commitsSinceReviewAtom: () => Atom.make(() => mocks.since),
    useAgentReviewSupported: () => true,
    useAgentReviewWritable: () => mocks.writable,
  };
});

import { useReviewDrafts } from "./drafts";
import { ThreadReviewCard } from "./ThreadReviewCard";

const ENVIRONMENT = EnvironmentId.make("env-1");
const threadRef = { environmentId: ENVIRONMENT, threadId: ThreadId.make("review-thread") };

const concern = (id: string, over: Partial<AgentReviewConcern> = {}): AgentReviewConcern => ({
  id: AgentReviewConcernId.make(id),
  severity: "should-fix",
  file: `src/${id}.ts`,
  line: 10,
  side: "right",
  body: `Concern ${id}\nMore detail`,
  state: { type: "proposed" },
  ...over,
});

const review = (
  concerns: ReadonlyArray<AgentReviewConcern>,
  over: Partial<AgentReviewProposal> = {},
): AgentReviewProposal => ({
  id: AgentReviewProposalId.make("r1"),
  threadId: threadRef.threadId,
  pullRequest: {
    environmentId: ENVIRONMENT,
    projectId: ProjectId.make("project-1"),
    repository: "group/app",
    number: 12,
    headSha: "aaaaaaa1111",
  },
  verdict: "request-changes",
  summary: "Two problems.",
  checks: [
    { name: "typecheck", result: "passed", note: "" },
    { name: "test", result: "failed", note: "1 failure" },
  ],
  notVerified: ["The mobile client"],
  concerns,
  revision: 3,
  state: "open",
  createdAt: "2026-12-09T00:00:00.000Z",
  updatedAt: "2026-12-09T00:00:00.000Z",
  ...over,
});

const written = (proposal: AgentReviewProposal) => ({
  _tag: "Success",
  value: { proposal, stale: false },
});

const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
const buttons = (root: ReactTestInstance) => root.findAll((node) => node.type === "button");
const button = (root: ReactTestInstance, text: string) => {
  const found = buttons(root).find(
    (node) => textOf(node) === text || node.props["aria-label"] === text,
  );
  if (found === undefined) throw new Error(`No button "${text}"`);
  return found;
};
const rowsOf = (view: ReactTestRenderer) =>
  view.root.findAll((node) => node.type === "li" && node.props["data-state"] !== undefined);
const dialog = (view: ReactTestRenderer) =>
  view.root.findAll((node) => node.type === "div" && node.props["data-dialog"] === true)[0];

let view: ReactTestRenderer | null = null;
const render = async () => {
  await act(async () => {
    view = create(<ThreadReviewCard threadRef={threadRef} />);
  });
  return view!;
};

beforeEach(() => {
  mocks.writable = true;
  mocks.detail = { headSha: "aaaaaaa1111", author: { login: "me" }, viewer: "me" };
  mocks.since = null;
  for (const command of Object.values(mocks.commands)) command.mockReset();
  mocks.reviewAgain.mockReset();
  mocks.navigate.mockReset();
  mocks.openLink.mockReset();
  mocks.openLink.mockResolvedValue(undefined);
});
afterEach(async () => {
  if (view !== null) await act(async () => view!.unmount());
  view = null;
  useReviewDrafts.setState({ written: {}, unticked: {} });
});

it("renders nothing without an open review", async () => {
  mocks.proposal = null;
  expect((await render()).toJSON()).toBeNull();
  await act(async () => view!.unmount());
  mocks.proposal = review([concern("a")], { state: "closed" });
  view = null;
  expect((await render()).toJSON()).toBeNull();
});

it("shows the verdict, reviewed head, checks and what was not verified", async () => {
  mocks.proposal = review([concern("a")]);
  const text = textOf((await render()).root);
  expect(text).toContain("Request changes");
  expect(text).toContain("at aaaaaaa");
  expect(text).toContain("typecheck passed");
  expect(text).toContain("test failed");
  expect(text).toContain("The mobile client");
  expect(text).toContain("Two problems.");
});

it("renders one row per concern with its severity, location, first line and state", async () => {
  mocks.proposal = review([
    concern("proposed", { severity: "blocking" }),
    concern("discarded", { state: { type: "discarded" }, line: null }),
    concern("posted", { state: { type: "posted", url: "https://gitlab.example.com/n/1" } }),
    concern("fixing", { state: { type: "fixing", threadId: ThreadId.make("fix-thread") } }),
    concern("fixed", { severity: "nit", state: { type: "fixed", commit: "cafef00d1234" } }),
  ]);
  const card = await render();
  const rows = rowsOf(card);
  expect(rows.map((row) => row.props["data-state"])).toEqual([
    "proposed",
    "discarded",
    "posted",
    "fixing",
    "fixed",
  ]);
  expect(textOf(rows[0]!)).toBe("Blockingsrc/proposed.ts:10Concern proposed");
  expect(textOf(rows[1]!)).toBe("Should fixsrc/discarded.tsConcern discardedDiscarded");
  expect(textOf(rows[2]!)).toBe("Should fixsrc/posted.ts:10Concern postedPosted");
  expect(textOf(rows[3]!)).toBe("Should fixsrc/fixing.ts:10Concern fixingFixing");
  expect(textOf(rows[4]!)).toBe("Nitsrc/fixed.ts:10Concern fixedFixed in cafef00");
  // Only a proposed concern can be ticked; a discarded one is greyed out.
  expect(rows[0]!.findAll((node) => node.type === "input")).toHaveLength(1);
  expect(rows[1]!.findAll((node) => node.type === "input")).toHaveLength(0);
  expect(rows[1]!.props.className).toContain("opacity-50");

  await act(async () => button(rows[2]!, "Posted").props.onClick({}));
  expect(mocks.openLink).toHaveBeenCalledWith("https://gitlab.example.com/n/1", { event: {} });
  await act(async () => button(rows[3]!, "Fixing").props.onClick());
  expect(mocks.navigate).toHaveBeenCalledWith({
    to: "/$environmentId/$threadId",
    params: { environmentId: "env-1", threadId: "fix-thread" },
  });
});

it("draws each concern with the shared review row and severity badge", async () => {
  mocks.proposal = review([
    concern("blocking", { severity: "blocking" }),
    concern("nit", { severity: "nit" }),
  ]);
  const rows = rowsOf(await render());
  expect(rows.map((row) => row.props["data-review-row"])).toEqual(["", ""]);
  expect(
    rows.map(
      (row) => row.find((node) => node.props["data-review-badge"] !== undefined).props.variant,
    ),
  ).toEqual(["error", "outline"]);
  const verdict = view!.root.find(
    (node) => node.props["data-review-badge"] !== undefined && textOf(node) === "Request changes",
  );
  expect(verdict.props.variant).toBe("error");
  expect(
    textOf(
      view!.root.find((node) => node.type === "ul" && node.props["aria-label"] === "Not verified"),
    ),
  ).toBe("The mobile client");
});

it("discards a concern and restores it", async () => {
  const before = review([concern("a"), concern("b")]);
  mocks.proposal = before;
  const discardedReview = review([concern("a", { state: { type: "discarded" } }), concern("b")], {
    revision: 4,
  });
  mocks.commands.setDiscarded.mockResolvedValueOnce(written(discardedReview));
  mocks.commands.setDiscarded.mockResolvedValueOnce(
    written(review([concern("a"), concern("b")], { revision: 5 })),
  );
  const card = await render();

  await act(async () => button(card.root, "Discard src/a.ts:10").props.onClick());
  expect(mocks.commands.setDiscarded).toHaveBeenLastCalledWith({
    environmentId: ENVIRONMENT,
    input: { proposalId: "r1", expectedRevision: 3, concernIds: ["a"], discarded: true },
  });
  expect(rowsOf(card)[0]!.props["data-state"]).toBe("discarded");
  expect(rowsOf(card)[0]!.props.className).toContain("opacity-50");
  expect(textOf(button(card.root, "Post 1 to PR"))).toBe("Post 1 to PR");

  await act(async () => button(card.root, "Restore src/a.ts:10").props.onClick());
  expect(mocks.commands.setDiscarded).toHaveBeenLastCalledWith({
    environmentId: ENVIRONMENT,
    input: { proposalId: "r1", expectedRevision: 4, concernIds: ["a"], discarded: false },
  });
  expect(rowsOf(card)[0]!.props["data-state"]).toBe("proposed");
  expect(rowsOf(card)[0]!.props.className).not.toContain("opacity-50");
  expect(textOf(button(card.root, "Post 2 to PR"))).toBe("Post 2 to PR");
});

it("posts only the ticked concerns, after confirming they can only be removed on the host", async () => {
  mocks.proposal = review([concern("a"), concern("b"), concern("c")]);
  mocks.commands.post.mockResolvedValue(written(review([concern("a")], { revision: 4 })));
  const card = await render();
  // Untick b.
  await act(async () => rowsOf(card)[1]!.findByType("input").props.onChange());
  await act(async () => button(card.root, "Post 2 to PR").props.onClick());
  expect(mocks.commands.post).not.toHaveBeenCalled();
  expect(textOf(dialog(card)!)).toContain("Posted comments can only be removed on the host.");

  await act(async () => button(dialog(card)!, "Post").props.onClick());
  expect(mocks.commands.post).toHaveBeenCalledWith({
    environmentId: ENVIRONMENT,
    input: { proposalId: "r1", expectedRevision: 3, concernIds: ["a", "c"] },
  });
});

it("warns before fixing on another author's pull request, and fixes at once on one's own", async () => {
  mocks.proposal = review([concern("a"), concern("b")]);
  mocks.commands.fix.mockResolvedValue(written(review([concern("a")], { revision: 4 })));
  mocks.detail = { headSha: "aaaaaaa1111", author: { login: "ana" }, viewer: "me" };
  let card = await render();
  await act(async () => button(card.root, "Fix 2 in a thread").props.onClick());
  expect(mocks.commands.fix).not.toHaveBeenCalled();
  expect(textOf(dialog(card)!)).toContain(
    "ana opened this PR. Pushing the fix would land on their branch.",
  );
  await act(async () => button(dialog(card)!, "Fix anyway").props.onClick());
  expect(mocks.commands.fix).toHaveBeenCalledWith({
    environmentId: ENVIRONMENT,
    input: { proposalId: "r1", expectedRevision: 3, concernIds: ["a", "b"] },
  });
  await act(async () => view!.unmount());
  useReviewDrafts.setState({ written: {}, unticked: {} });

  mocks.commands.fix.mockClear();
  mocks.detail = { headSha: "aaaaaaa1111", author: { login: "me" }, viewer: "me" };
  view = null;
  card = await render();
  await act(async () => button(card.root, "Fix 2 in a thread").props.onClick());
  expect(dialog(card)).toBeUndefined();
  expect(mocks.commands.fix).toHaveBeenCalledTimes(1);
});

it("says when the head moved, flags the concerns whose lines changed, and offers Review again", async () => {
  mocks.proposal = review([concern("a"), concern("b")]);
  mocks.detail = { headSha: "bbbbbbb2222", author: { login: "me" }, viewer: "me" };
  mocks.since = {
    patches: [
      [
        "diff --git a/src/a.ts b/src/a.ts",
        "--- a/src/a.ts",
        "+++ b/src/a.ts",
        "@@ -10,1 +10,1 @@",
        "-old",
        "+new",
      ].join("\n"),
    ],
  };
  const card = await render();
  expect(textOf(card.root)).toContain(
    "New commits were pushed since this review. Concerns whose lines changed: 1.",
  );
  const flags = rowsOf(card).map(
    (row) =>
      row.findAll((node) => node.props["aria-label"] === "Its line changed since the review")
        .length,
  );
  expect(flags).toEqual([1, 0]);
  await act(async () => button(card.root, "Review again").props.onClick());
  expect(mocks.reviewAgain).toHaveBeenCalledWith({
    environmentId: ENVIRONMENT,
    projectId: "project-1",
    repository: "group/app",
    number: 12,
  });
});

it("shows no Review again while the head is the reviewed one", async () => {
  mocks.proposal = review([concern("a")]);
  const card = await render();
  expect(buttons(card.root).some((node) => textOf(node) === "Review again")).toBe(false);
});

it("asks before closing with ticked concerns neither posted nor fixed", async () => {
  mocks.proposal = review([concern("a")]);
  mocks.commands.close.mockResolvedValue({
    _tag: "Success",
    value: review([concern("a")], { state: "closed", revision: 4 }),
  });
  const card = await render();
  await act(async () => button(card.root, "Close").props.onClick());
  expect(mocks.commands.close).not.toHaveBeenCalled();
  expect(textOf(dialog(card)!)).toContain("Some ticked concerns were neither posted nor fixed.");
  await act(async () => button(dialog(card)!, "Close").props.onClick());
  expect(mocks.commands.close).toHaveBeenCalledWith({
    environmentId: ENVIRONMENT,
    input: { proposalId: "r1" },
  });
  expect(card.toJSON()).toBeNull();
});

it("edits the summary and verdict on the card", async () => {
  mocks.proposal = review([concern("a")]);
  mocks.commands.edit.mockResolvedValue(
    written(review([concern("a")], { revision: 4, summary: "One problem.", verdict: "comment" })),
  );
  const card = await render();
  await act(async () => button(card.root, "Edit").props.onClick());
  await act(async () => button(card.root, "Comment").props.onClick());
  await act(async () =>
    card.root.findByType("textarea").props.onChange({ target: { value: " One problem. " } }),
  );
  await act(async () => button(card.root, "Save").props.onClick());
  expect(mocks.commands.edit).toHaveBeenCalledWith({
    environmentId: ENVIRONMENT,
    input: { proposalId: "r1", expectedRevision: 3, summary: "One problem.", verdict: "comment" },
  });
  expect(textOf(card.root)).toContain("One problem.");
  expect(card.root.findAll((node) => node.type === "textarea")).toEqual([]);
});

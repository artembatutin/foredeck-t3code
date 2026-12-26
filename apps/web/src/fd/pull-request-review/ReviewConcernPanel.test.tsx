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
  Badge: ({ children }: { children?: ReactNode }) => <span data-badge>{children}</span>,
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
vi.mock("../../components/ui/input", () => ({ Input: (props: object) => <input {...props} /> }));
vi.mock("../../components/ui/switch", () => ({
  Switch: ({
    checked,
    onCheckedChange,
  }: {
    checked: boolean;
    onCheckedChange: (checked: boolean) => void;
  }) => (
    <input
      type="checkbox"
      data-switch
      checked={checked}
      onChange={() => onCheckedChange(!checked)}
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
    pullRequestPatchAtom: () =>
      Atom.make(() =>
        [
          "diff --git a/src/b.ts b/src/b.ts",
          "--- a/src/b.ts",
          "+++ b/src/b.ts",
          "@@ -9,2 +9,2 @@",
          " nine",
          "-ten old",
          "+ten new",
        ].join("\n"),
      ),
    useAgentReviewSupported: () => true,
    useAgentReviewWritable: () => mocks.writable,
  };
});

import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useRightPanelStore } from "../../rightPanelStore";
import { useReviewDrafts } from "./drafts";
import { ReviewConcernPanel } from "./ReviewConcernPanel";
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
  verdict: "comment",
  summary: "Looks fine.",
  checks: [],
  notVerified: [],
  concerns,
  revision: 3,
  state: "open",
  createdAt: "2026-12-09T00:00:00.000Z",
  updatedAt: "2026-12-09T00:00:00.000Z",
  ...over,
});

const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
const button = (root: ReactTestInstance, text: string) => {
  const found = root
    .findAll((node) => node.type === "button")
    .find((node) => textOf(node) === text || node.props["aria-label"] === text);
  if (found === undefined) throw new Error(`No button "${text}"`);
  return found;
};

function Panel() {
  const surface = useRightPanelStore((state) =>
    state.byThreadKey[scopedThreadKey(threadRef)]?.surfaces.find(
      (each) => each.kind === "review-concern",
    ),
  );
  return surface?.kind === "review-concern" ? (
    <aside>
      <ReviewConcernPanel panelRef={threadRef} surface={surface} />
    </aside>
  ) : null;
}

let view: ReactTestRenderer | null = null;
const render = async () => {
  await act(async () => {
    view = create(
      <>
        <ThreadReviewCard threadRef={threadRef} />
        <Panel />
      </>,
    );
  });
  return view!;
};
const panel = (card: ReactTestRenderer) => card.root.findAllByType("aside")[0];

beforeEach(() => {
  mocks.writable = true;
  mocks.detail = { headSha: "aaaaaaa1111", author: { login: "me" }, viewer: "me" };
  for (const command of Object.values(mocks.commands)) command.mockReset();
});
afterEach(async () => {
  if (view !== null) await act(async () => view!.unmount());
  view = null;
  useReviewDrafts.setState({ written: {}, unticked: {} });
  useRightPanelStore.setState({ byThreadKey: {} });
});

it("opens a clicked concern in the right panel with its diff lines, text and fix, and steps through", async () => {
  mocks.proposal = review([
    concern("a"),
    concern("b", { severity: "blocking", suggestedFix: "Use the new name." }),
  ]);
  const card = await render();
  expect(panel(card)).toBeUndefined();

  await act(async () => button(card.root, "Concern b").props.onClick());
  let shown = panel(card)!;
  expect(textOf(shown)).toContain("2 of 2");
  expect(textOf(shown)).toContain("src/b.ts:10");
  expect(textOf(shown)).toContain("Concern b\nMore detail");
  expect(textOf(shown)).toContain("Use the new name.");
  expect(textOf(shown.find((node) => node.props["aria-label"] === "Diff lines"))).toContain(
    "ten new",
  );
  expect(button(card.root, "Concern b").props["aria-current"]).toBe("true");

  await act(async () => button(shown, "Previous").props.onClick());
  shown = panel(card)!;
  expect(textOf(shown)).toContain("1 of 2");
  expect(textOf(shown)).toContain("Concern a");
  expect(button(shown, "Previous").props.disabled).toBe(true);
});

it("edits a concern's text, severity and line from the panel", async () => {
  mocks.proposal = review([concern("a")]);
  mocks.commands.edit.mockResolvedValue({
    _tag: "Success",
    value: {
      proposal: review([concern("a", { severity: "nit", line: 12, body: "Rename it." })], {
        revision: 4,
      }),
      stale: false,
    },
  });
  const card = await render();
  await act(async () => button(card.root, "Concern a").props.onClick());
  const shown = () => panel(card)!;
  await act(async () => button(shown(), "Edit").props.onClick());
  await act(async () => button(shown(), "Nit").props.onClick());
  await act(async () =>
    shown()
      .find((node) => node.type === "input" && node.props.inputMode === "numeric")
      .props.onChange({ target: { value: "12" } }),
  );
  await act(async () =>
    shown()
      .findByType("textarea")
      .props.onChange({ target: { value: " Rename it. " } }),
  );
  await act(async () => button(shown(), "Save").props.onClick());
  expect(mocks.commands.edit).toHaveBeenCalledWith({
    environmentId: ENVIRONMENT,
    input: {
      proposalId: "r1",
      expectedRevision: 3,
      concern: {
        id: "a",
        severity: "nit",
        file: "src/a.ts",
        line: 12,
        side: "right",
        body: "Rename it.",
      },
    },
  });
  expect(textOf(shown())).toContain("src/a.ts:12");
  expect(textOf(card.root.findAll((node) => node.type === "li")[0]!)).toContain("Rename it.");
});

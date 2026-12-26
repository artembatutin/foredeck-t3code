import { cloneElement, useState, type ReactElement, type ReactNode } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  passthrough: ({ children }: { children?: unknown }) => children ?? null,
}));
vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  const sourceGT = await (await import("gt-react/testing")).getGT();
  const passthrough = ({ children }: { children?: unknown }) => children ?? null;
  return {
    ...gt,
    useGT: () => sourceGT,
    useMessages: () => gt.mSource,
    T: passthrough,
    Var: passthrough,
  };
});
vi.mock("~/components/ui/button", () => ({ Button: (props: object) => <button {...props} /> }));
vi.mock("~/components/ui/badge", () => ({
  Badge: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("~/components/ui/popover", () => ({
  Popover: mocks.passthrough,
  PopoverPopup: mocks.passthrough,
  PopoverTitle: mocks.passthrough,
  PopoverTrigger: ({ render, children }: { render: ReactElement; children: ReactNode }) =>
    cloneElement(render, {}, children),
}));
vi.mock("~/components/ui/menu", () => ({
  Menu: mocks.passthrough,
  MenuPopup: mocks.passthrough,
  MenuTrigger: ({ render, children }: { render: ReactElement; children: ReactNode }) =>
    cloneElement(render, {}, children),
  MenuItem: (props: object) => <button {...props} />,
}));
vi.mock("~/components/ui/alert-dialog", () => ({
  AlertDialog: () => null,
  AlertDialogPopup: mocks.passthrough,
  AlertDialogHeader: mocks.passthrough,
  AlertDialogFooter: mocks.passthrough,
  AlertDialogTitle: mocks.passthrough,
  AlertDialogDescription: mocks.passthrough,
  AlertDialogClose: mocks.passthrough,
}));
vi.mock("./assignmentReads", () => ({
  useOverviewEpochs: () => ({ factory: null, work: null }),
  useFactoryCancelFamily: () => "single",
}));
vi.mock("./ReviewStartCard", () => ({
  ReviewStartCard: ({ target }: { target: { ideaId: string } }) => (
    <div data-review-card={target.ideaId} />
  ),
}));
vi.mock("../pull-request-review", () => ({ ThreadReviewCard: () => null }));
vi.mock("../work-management", () => ({
  // Shows the thread it mounted on, so a card kept across a thread change still shows the old one.
  ThreadProposalCard: ({ threadRef }: { threadRef: ScopedThreadRef }) => {
    const [mountedOn] = useState(threadRef.threadId);
    return <aside data-proposal-card={mountedOn} />;
  },
}));
vi.mock("~/state/entities", () => ({
  useProjects: () => [],
  useQuietThreadShells: () => [],
  useThreadShell: () => ({ projectId: "p", latestRun: null }),
}));
vi.mock("~/state/environments", () => ({
  useEnvironment: () => ({ connection: { phase: "connected" } }),
}));
vi.mock("~/hooks/useLiveRefresh", () => ({ useLiveRefresh: () => undefined }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => true }));
vi.mock("./commands", () => ({
  readOverview: "read-overview",
  controlAssignment: { permissionAtom: () => "allowed" },
}));
vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: (command: unknown) => (command === "read-overview" ? mocks.read : vi.fn()),
}));
import { ThreadComposerPanels } from "./ThreadComposerPanels";

const ideaOverview = {
  _tag: "Success" as const,
  value: {
    assignments: [],
    ideas: [
      {
        projectId: ProjectId.make("p"),
        ideaId: "saved",
        title: "Export visible rows",
        goal: "Export visible rows",
        brief: "Export visible rows",
        authorized: false,
        priority: null,
        priorityReason: "",
      },
    ],
  },
};

const environmentId = EnvironmentId.make("env");
const assistant = { environmentId, threadId: ThreadId.make("fd-assistant-project-p") };

// What the chat view renders above its composer: the provider subagent bar, absent here, first.
function ChatViewComposerTop({ threadRef }: { threadRef: ScopedThreadRef }) {
  return (
    <div>
      {null}
      <ThreadComposerPanels threadRef={threadRef} />
    </div>
  );
}

const sections = (view: ReactTestRenderer) =>
  view.root.findAll(
    (node) => node.type === "section" && node.props["aria-label"] === "Ideas and assignments",
  );
const proposalCards = (view: ReactTestRenderer) =>
  view.root
    .findAll((node) => node.type === "aside")
    .map((node) => node.props["data-proposal-card"]);
const reviewCards = (view: ReactTestRenderer) =>
  view.root.findAll((node) => node.type === "div" && node.props["data-review-card"] !== undefined);
const reviewButton = (view: ReactTestRenderer) =>
  view.root.find(
    (node) =>
      node.type === "button" &&
      node.props["aria-label"] === "Review and start: Export visible rows",
  );

beforeEach(() => {
  mocks.read.mockResolvedValue(ideaOverview);
});

afterEach(() => {
  vi.clearAllMocks();
});

it("keeps one Ideas and assignments panel and one overview read however often the chat view re-renders", async () => {
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(<ChatViewComposerTop threadRef={assistant} />);
  });
  for (let render = 0; render < 20; render++) {
    await act(async () => view.update(<ChatViewComposerTop threadRef={assistant} />));
  }
  expect(sections(view)).toHaveLength(1);
  expect(proposalCards(view)).toHaveLength(1);
  expect(mocks.read).toHaveBeenCalledTimes(1);

  await act(async () => reviewButton(view).props.onClick());
  expect(reviewCards(view)).toHaveLength(1);
  await act(async () => view.unmount());
});

it("shows only the proposal card on an ordinary thread", async () => {
  const ordinary = { environmentId, threadId: ThreadId.make("ordinary") };
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(<ChatViewComposerTop threadRef={ordinary} />);
  });
  expect(sections(view)).toHaveLength(0);
  expect(proposalCards(view)).toEqual(["ordinary"]);
  expect(mocks.read).not.toHaveBeenCalled();
  await act(async () => view.unmount());
});

it("starts both panels fresh when the open thread changes", async () => {
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(<ChatViewComposerTop threadRef={assistant} />);
  });
  await act(async () => reviewButton(view).props.onClick());
  expect(reviewCards(view)).toHaveLength(1);

  const other = { environmentId, threadId: ThreadId.make("fd-assistant-project-q") };
  await act(async () => view.update(<ChatViewComposerTop threadRef={other} />));
  expect(reviewCards(view)).toHaveLength(0);
  expect(sections(view)).toHaveLength(1);
  expect(proposalCards(view)).toEqual([other.threadId]);
  await act(async () => view.unmount());
});

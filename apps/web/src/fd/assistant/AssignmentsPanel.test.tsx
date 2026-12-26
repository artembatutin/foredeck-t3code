import { cloneElement, isValidElement, StrictMode, type ReactElement, type ReactNode } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  control: vi.fn(),
  navigate: vi.fn(),
  epochs: { factory: null as number | null, work: null as number | null },
  cancelFamily: "single" as string | null,
  connection: "connected",
  run: null as { runId: string; status: string; completedAt: string | null } | null,
  passthrough: ({ children }: { children?: unknown }) => children ?? null,
}));
vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  // GT's testing entry renders the English source with no provider and no React.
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
  Badge: ({ children, ...props }: { children: ReactNode; variant?: string; size?: string }) => (
    <span data-badge data-variant={props.variant} data-size={props.size}>
      {children}
    </span>
  ),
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
  MenuItem: (props: object) => <button data-menu-item {...props} />,
}));
vi.mock("~/components/ui/alert-dialog", () => ({
  AlertDialog: ({ open, children }: { open: boolean; children: ReactNode }) =>
    open ? <div data-dialog>{children}</div> : null,
  AlertDialogPopup: mocks.passthrough,
  AlertDialogHeader: mocks.passthrough,
  AlertDialogFooter: mocks.passthrough,
  AlertDialogTitle: mocks.passthrough,
  AlertDialogDescription: ({ children }: { children: ReactNode }) => (
    <p data-dialog-description>{children}</p>
  ),
  AlertDialogClose: mocks.passthrough,
}));
vi.mock("./assignmentReads", () => ({
  useOverviewEpochs: () => mocks.epochs,
  useFactoryCancelFamily: (_environmentId: unknown, deliveryId: string | null) =>
    deliveryId === null ? null : mocks.cancelFamily,
}));
vi.mock("~/state/entities", () => ({
  useProjects: () => [],
  useQuietThreadShells: () => [],
  useThreadShell: () => ({ latestRun: mocks.run }),
}));
vi.mock("~/state/environments", () => ({
  useEnvironment: () => ({ connection: { phase: mocks.connection } }),
}));
vi.mock("~/hooks/useLiveRefresh", () => ({ useLiveRefresh: () => undefined }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => true }));
vi.mock("./commands", () => ({
  readOverview: "read-overview",
  controlAssignment: { permissionAtom: () => "allowed" },
}));
vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: (command: unknown) => (command === "read-overview" ? mocks.read : mocks.control),
}));
import { FACTORY_CANCEL_TEXT } from "@t3tools/client-runtime/fd/factory";
import { CancelDeliveryDialog, FD_TONE_BADGE_VARIANT } from "../list-rows";
import { AssignmentsPanel, OVERVIEW_CHANGE_SETTLE_MS } from "./AssignmentsPanel";

beforeEach(() => {
  mocks.connection = "connected";
  mocks.run = null;
});

afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
  mocks.epochs = { factory: null, work: null };
  mocks.cancelFamily = "single";
});

const overview = (state: string) => ({
  _tag: "Success" as const,
  value: {
    ideas: [],
    assignments: [
      {
        assignmentId: "a-1",
        projectId: ProjectId.make("p"),
        ideaId: "i-1",
        state,
        attempt: 1,
        goal: "Ship it",
        brief: "",
        threadId: null,
        runId: null,
        evidence: [],
        notice: "",
      },
    ],
  },
});

const threadRef = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("manager") };
const labelOf = (children: unknown) =>
  isValidElement<{ children?: unknown }>(children) ? children.props.children : children;
const badge = (view: ReactTestRenderer) =>
  view.root.findAll((node) => node.props["data-badge"] === true)[0]?.props.children;
const menuItem = (view: ReactTestRenderer, label: string) =>
  view.root.findAll(
    (node) => node.props["data-menu-item"] === true && node.props.children === label,
  )[0]!;

it("draws a neutral assignment state in the shared neutral badge, at the one badge size", async () => {
  mocks.read.mockResolvedValue(overview("running"));
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(<AssignmentsPanel threadRef={threadRef} />);
  });
  const shown = view.root.findAll((node) => node.props["data-badge"] === true)[0]!;
  expect(shown.props["data-variant"]).toBe(FD_TONE_BADGE_VARIANT.neutral);
  expect(shown.props["data-size"]).toBeUndefined();
  await act(async () => view.unmount());
});

it("shows an assignment's new state right after a control action succeeds", async () => {
  mocks.read.mockResolvedValue(overview("running"));
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(<AssignmentsPanel threadRef={threadRef} />);
  });
  expect(badge(view)).toBe("Running");
  expect(mocks.read).toHaveBeenCalledTimes(1);

  mocks.control.mockResolvedValue({ _tag: "Success", value: undefined });
  mocks.read.mockResolvedValue(overview("stopped"));
  await act(async () => {
    await menuItem(view, "Stop").props.onClick();
  });
  expect(mocks.control).toHaveBeenCalledWith({
    environmentId: threadRef.environmentId,
    input: { assignmentId: "a-1", managerThreadId: threadRef.threadId, action: "stop" },
  });
  expect(mocks.read).toHaveBeenCalledTimes(2);
  expect(badge(view)).toBe("Stopped");
  // The stopped assignment now offers Resume.
  expect(menuItem(view, "Resume")).toBeDefined();
  await act(async () => view.unmount());
});

it("does not reread the overview when a control action fails", async () => {
  mocks.read.mockResolvedValue(overview("failed"));
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(<AssignmentsPanel threadRef={threadRef} />);
  });
  mocks.control.mockResolvedValue({ _tag: "Failure", cause: "refused" });
  await act(async () => {
    await menuItem(view, "Retry").props.onClick();
  });
  expect(mocks.read).toHaveBeenCalledTimes(1);
  expect(badge(view)).toBe("Failed");
  await act(async () => view.unmount());
});

const factoryOverview = (state: string, status: string) => {
  const success = overview(state);
  return {
    ...success,
    value: {
      ...success.value,
      assignments: success.value.assignments.map((item) => ({
        ...item,
        executor: "factory",
        workItem: {
          sourceId: "7e2aa85e-9347-44ce-b019-cb8dfd365b20",
          itemId: "fd-aaaaaa",
          key: "fd-aaaaaa",
          url: null,
        },
        factory: {
          deliveryId: "d1",
          status,
          stage: "verify",
          needsYou: "Verify failed.",
          capacityWait: false,
          automaticWaits: { waiting: 0, blocked: 0 },
          endedDispositions: 0,
          notices: [],
          pullRequestUrl: "https://github.com/acme/alpha/pull/7",
          threadId: null,
        },
      })),
    },
  };
};

const dialog = (view: ReactTestRenderer) =>
  view.root.findAll((node) => node.props["data-dialog"] === true)[0];
const dialogText = (view: ReactTestRenderer) =>
  view.root.findAll((node) => node.props["data-dialog-description"] === true)[0]?.props.children;
const button = (view: ReactTestRenderer, label: string) =>
  view.root.findAll((node) => node.type === "button" && labelOf(node.props.children) === label)[0]!;

const menuLabels = (view: ReactTestRenderer) =>
  view.root
    .findAll((node) => node.props["data-menu-item"] === true)
    .map((node) => node.props.children);

it("offers a Factory row only what the server accepts, and refreshes after it", async () => {
  mocks.read.mockResolvedValue(factoryOverview("needs-input", "waiting"));
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(<AssignmentsPanel threadRef={threadRef} />);
  });
  // A plan gate is approved in Work, and neither stops nor resumes from here.
  expect(menuLabels(view)).toEqual(["Cancel"]);

  mocks.read.mockResolvedValue(factoryOverview("needs-input", "blocked"));
  mocks.control.mockResolvedValue({ _tag: "Failure", cause: "refused" });
  await act(async () => {
    menuItem(view, "Cancel").props.onClick();
  });
  await act(async () => {
    button(view, "Cancel delivery").props.onClick();
  });
  expect(mocks.read).toHaveBeenCalledTimes(1);
  mocks.control.mockResolvedValue({ _tag: "Success", value: undefined });
  await act(async () => {
    menuItem(view, "Cancel").props.onClick();
  });
  await act(async () => {
    button(view, "Cancel delivery").props.onClick();
  });
  expect(mocks.read).toHaveBeenCalledTimes(2);
  expect(menuLabels(view)).toEqual(["Resume", "Cancel"]);
  await act(async () => view.unmount());
});

it("says who proposed and who authorized an idea and its delivery", async () => {
  const success = factoryOverview("running", "running");
  mocks.read.mockResolvedValue({
    ...success,
    value: {
      ideas: [
        {
          projectId: ProjectId.make("p"),
          ideaId: "i-2",
          goal: "Show elapsed time",
          brief: "",
          authorized: false,
          priority: null,
          priorityReason: "",
          origin: "rater",
        },
      ],
      assignments: success.value.assignments.map((item) => ({
        ...item,
        origin: "rater",
        authorizedBy: "intake",
      })),
    },
  });
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(<AssignmentsPanel threadRef={threadRef} />);
  });
  const lines = view.root.findAllByType("p").map((node) => node.props.children);
  expect(lines).toContain("Proposed by the rater, authorized by automatic intake.");
  expect(lines).toContain("Proposed by the rater, not authorized yet.");
  await act(async () => view.unmount());
});

it("opens a Factory row's Work item from the row", async () => {
  mocks.read.mockResolvedValue(factoryOverview("running", "running"));
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(<AssignmentsPanel threadRef={threadRef} />);
  });
  const open = view.root.findAll(
    (node) => node.type === "button" && labelOf(node.props.children) === "Open in Work",
  )[0]!;
  await act(async () => open.props.onClick());
  expect(mocks.navigate).toHaveBeenCalledWith({
    to: "/work",
    search: {
      project: "env:p",
      item: "7e2aa85e-9347-44ce-b019-cb8dfd365b20:fd-aaaaaa",
    },
  });
  await act(async () => view.unmount());
});

it("asks before cancelling a Factory delivery, saying what its family loses", async () => {
  mocks.read.mockResolvedValue(factoryOverview("running", "running"));
  mocks.cancelFamily = "child";
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(<AssignmentsPanel threadRef={threadRef} />);
  });
  await act(async () => {
    menuItem(view, "Cancel").props.onClick();
  });
  expect(mocks.control).not.toHaveBeenCalled();
  expect(dialogText(view)).toBe(FACTORY_CANCEL_TEXT.child);
  const shared = view.root.findAllByType(CancelDeliveryDialog);
  expect(shared).toHaveLength(1);
  expect(shared[0]!.props).toMatchObject({ open: true, family: "child" });

  // Keeping it closes the confirmation and changes nothing.
  await act(async () => {
    dialog(view)!.parent!.props.onOpenChange(false);
  });
  expect(dialog(view)).toBeUndefined();
  expect(mocks.control).not.toHaveBeenCalled();
});

it("cannot confirm a delivery's cancel until its family is known", async () => {
  mocks.read.mockResolvedValue(factoryOverview("running", "running"));
  mocks.cancelFamily = null;
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(<AssignmentsPanel threadRef={threadRef} />);
  });
  await act(async () => {
    menuItem(view, "Cancel").props.onClick();
  });
  expect(button(view, "Cancel delivery").props.disabled).toBe(true);
});

it("asks before cancelling an ordinary assignment, then cancels it", async () => {
  mocks.read.mockResolvedValue(overview("running"));
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(<AssignmentsPanel threadRef={threadRef} />);
  });
  await act(async () => {
    menuItem(view, "Cancel").props.onClick();
  });
  expect(mocks.control).not.toHaveBeenCalled();
  mocks.control.mockResolvedValue({ _tag: "Success", value: undefined });
  mocks.read.mockResolvedValue(overview("cancelled"));
  await act(async () => {
    button(view, "Cancel assignment").props.onClick();
  });
  expect(mocks.control).toHaveBeenCalledWith({
    environmentId: threadRef.environmentId,
    input: { assignmentId: "a-1", managerThreadId: threadRef.threadId, action: "cancel" },
  });
  expect(dialog(view)).toBeUndefined();
  expect(badge(view)).toBe("Cancelled");
});

it("keeps the latest overview read started, whichever finishes last", async () => {
  let finishFirst!: (value: unknown) => void;
  mocks.read.mockReturnValueOnce(new Promise((resolve) => (finishFirst = resolve)));
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(<AssignmentsPanel threadRef={threadRef} />);
  });
  // A second environment's read starts and lands before the first one.
  const other = { ...threadRef, environmentId: EnvironmentId.make("env-2") };
  mocks.read.mockResolvedValueOnce(overview("stopped"));
  await act(async () => {
    view.update(<AssignmentsPanel threadRef={other} />);
  });
  expect(badge(view)).toBe("Stopped");
  await act(async () => {
    finishFirst(overview("running"));
  });
  expect(badge(view)).toBe("Stopped");
});

it("reads the overview again once Factory's or Work's epoch moves and settles", async () => {
  vi.useFakeTimers();
  mocks.read.mockResolvedValue(overview("running"));
  mocks.epochs = { factory: 3, work: 7 };
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(<AssignmentsPanel threadRef={threadRef} />);
  });
  expect(mocks.read).toHaveBeenCalledTimes(1);

  // The same epochs again read nothing.
  mocks.epochs = { factory: 3, work: 7 };
  await act(async () => {
    view.update(<AssignmentsPanel threadRef={threadRef} />);
  });
  await act(async () => {
    vi.advanceTimersByTime(OVERVIEW_CHANGE_SETTLE_MS);
  });
  expect(mocks.read).toHaveBeenCalledTimes(1);

  // A burst of moves reads once, after it settles.
  mocks.read.mockResolvedValue(overview("needs-input"));
  mocks.epochs = { factory: 4, work: 7 };
  await act(async () => {
    view.update(<AssignmentsPanel threadRef={threadRef} />);
  });
  mocks.epochs = { factory: 4, work: 8 };
  await act(async () => {
    view.update(<AssignmentsPanel threadRef={threadRef} />);
  });
  expect(mocks.read).toHaveBeenCalledTimes(1);
  await act(async () => {
    vi.advanceTimersByTime(OVERVIEW_CHANGE_SETTLE_MS);
  });
  expect(mocks.read).toHaveBeenCalledTimes(2);
  expect(badge(view)).toBe("Needs input");

  // A move that was still settling when the panel closed reads nothing.
  mocks.epochs = { factory: 5, work: 8 };
  await act(async () => {
    view.update(<AssignmentsPanel threadRef={threadRef} />);
  });
  await act(async () => view.unmount());
  await act(async () => {
    vi.advanceTimersByTime(OVERVIEW_CHANGE_SETTLE_MS);
  });
  expect(mocks.read).toHaveBeenCalledTimes(2);
});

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
const rerender = async (view: ReactTestRenderer) => {
  await act(async () => view.update(<AssignmentsPanel threadRef={threadRef} />));
};

it("loads saved ideas as soon as the mounted environment connects and reconnects", async () => {
  mocks.connection = "connecting";
  mocks.read.mockResolvedValue(ideaOverview);
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(<AssignmentsPanel threadRef={threadRef} />);
  });
  expect(mocks.read).not.toHaveBeenCalled();
  mocks.connection = "connected";
  await rerender(view);
  expect(mocks.read).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(view.toJSON())).toContain("Export visible rows");
  mocks.connection = "reconnecting";
  await rerender(view);
  mocks.connection = "connected";
  await rerender(view);
  expect(mocks.read).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(view.toJSON())).not.toContain("Status unavailable");
  await act(async () => view.unmount());
});

it("refreshes newly saved ideas after the assistant completes a turn, without reads while streaming", async () => {
  mocks.read.mockResolvedValue({ _tag: "Success", value: { ideas: [], assignments: [] } });
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(<AssignmentsPanel threadRef={threadRef} />);
  });
  expect(mocks.read).toHaveBeenCalledTimes(1);
  mocks.run = { runId: "discussion", status: "running", completedAt: null };
  await rerender(view);
  await rerender(view);
  expect(mocks.read).toHaveBeenCalledTimes(1);
  mocks.read.mockResolvedValue(ideaOverview);
  mocks.run = { ...mocks.run, status: "completed", completedAt: "2026-11-09T20:00:00Z" };
  await rerender(view);
  expect(mocks.read).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(view.toJSON())).toContain("Export visible rows");
  await rerender(view);
  expect(mocks.read).toHaveBeenCalledTimes(2);
  mocks.run = { runId: "capture", status: "running", completedAt: null };
  await rerender(view);
  expect(mocks.read).toHaveBeenCalledTimes(2);
  await act(async () => view.unmount());
});

it("ignores an old disconnected read that fails after the reconnect loaded fresh ideas", async () => {
  let failOld!: (value: { _tag: "Failure"; cause: string }) => void;
  mocks.read.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        failOld = resolve;
      }),
  );
  mocks.read.mockResolvedValue(ideaOverview);
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(<AssignmentsPanel threadRef={threadRef} />);
  });
  mocks.connection = "reconnecting";
  await rerender(view);
  mocks.connection = "connected";
  await rerender(view);
  expect(JSON.stringify(view.toJSON())).toContain("Export visible rows");
  await act(async () => failOld({ _tag: "Failure", cause: "not connected" }));
  expect(JSON.stringify(view.toJSON())).not.toContain("Status unavailable");
  expect(JSON.stringify(view.toJSON())).toContain("Export visible rows");
  await act(async () => view.unmount());
});

it("loads ideas when development effect replay invalidates the first read", async () => {
  mocks.read.mockResolvedValue(ideaOverview);
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(
      <StrictMode>
        <AssignmentsPanel threadRef={threadRef} />
      </StrictMode>,
    );
  });
  expect(JSON.stringify(view.toJSON())).toContain("Export visible rows");
  expect(JSON.stringify(view.toJSON())).not.toContain("Status unavailable");
  await act(async () => view.unmount());
});

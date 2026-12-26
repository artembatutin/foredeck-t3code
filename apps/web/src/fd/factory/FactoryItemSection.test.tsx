import { RegistryContext } from "@effect/atom-react";
import { FACTORY_CANCEL_TEXT } from "@t3tools/client-runtime/fd/factory";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type FactoryDelivery,
  FactoryDeliveryId,
  FactoryError,
  type FactoryReviewSummary,
} from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { cloneElement, type ReactElement, type ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

// GT is initialized only in the browser; this resolves its hooks to English like `m()` does.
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

type Command =
  | "start"
  | "stop"
  | "resume"
  | "cancel"
  | "closeItemOnMerge"
  | "merge"
  | "updatePlan"
  | "approvePlan"
  | "rejectPlan"
  | "replan";

/** What the destination looks like to the section: the atoms it reads and the commands it sent. */
interface Destination {
  readonly connected: Atom.Writable<ReadonlyArray<EnvironmentId>>;
  readonly deliveries: Atom.Writable<
    AsyncResult.AsyncResult<{ readonly deliveries: ReadonlyArray<FactoryDelivery> }, never>
  >;
  readonly permitted: Record<Command, Atom.Writable<boolean>>;
  readonly sent: Array<readonly [Command, unknown]>;
}

/** The pull request the card reads, the thread shell linking it, and the actions it ran. */
const host = vi.hoisted(() => ({
  detail: undefined as unknown,
  thread: null as unknown,
  ran: [] as Array<{ action: string; method: unknown; headSha: unknown }>,
  projects: [] as Array<{ readonly id: string; readonly environmentId: string }>,
  openProjectSettings: vi.fn(),
  startHangs: false,
  /** Whether the server refuses a start for a missing verify command. */
  startNeedsSetup: false,
  /** The pull request action the runner reports in flight. */
  pendingAction: null as string | null,
  /** What reading the one delivery answers; unread while undefined. */
  record: undefined as unknown,
  /** What the queue block tells the card's header. */
  queueHeader: { queued: false, settingsLink: false },
  /** Whether the item's Work source can mark items done; null while unknown. */
  sourceTakesDone: null as boolean | null,
  toasts: [] as Array<unknown>,
  /** Whether asking for the item done on merge fails. */
  closeItemFails: false,
  /** The project's Factory settings; unread while undefined. */
  settings: undefined as unknown,
}));

const destination = vi.hoisted(() => {
  const box: { current: Destination | undefined } = { current: undefined };
  const get = () => {
    if (box.current === undefined) throw new Error("No destination set up.");
    return box.current;
  };
  return { box, get };
});

vi.mock("./state", async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const supported = Atom.make(true).pipe(Atom.keepAlive);
  const unread = Atom.make(AsyncResult.initial()).pipe(Atom.keepAlive);
  const command = (label: Command) => ({
    label,
    permissionAtom: () => destination.get().permitted[label],
  });
  return {
    factoryEnvironment: {
      supported: () => supported,
      planning: () => supported,
      deliveries: () => destination.get().deliveries,
      delivery: () =>
        host.record === undefined
          ? unread
          : Atom.make(AsyncResult.success(host.record)).pipe(Atom.keepAlive),
      start: command("start"),
      stop: command("stop"),
      resume: command("resume"),
      cancel: command("cancel"),
      settings: () =>
        host.settings === undefined
          ? unread
          : Atom.make(AsyncResult.success(host.settings)).pipe(Atom.keepAlive),
      closeItemOnMerge: command("closeItemOnMerge"),
      merge: command("merge"),
      updatePlan: command("updatePlan"),
      approvePlan: command("approvePlan"),
      rejectPlan: command("rejectPlan"),
      replan: command("replan"),
    },
  };
});
vi.mock("../../state/environments", async () => {
  const { useAtomValue } = await import("@effect/atom-react");
  return { useConnectedEnvironmentIds: () => useAtomValue(destination.get().connected) };
});
// Commands are recorded, never sent; their results reach the view only through the deliveries.
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: { readonly label: Command }) => (input: unknown) => {
    destination.get().sent.push([command.label, input]);
    if (command.label === "start" && host.startHangs) return new Promise(() => {});
    if (command.label === "start" && host.startNeedsSetup) {
      return Promise.resolve({
        _tag: "Failure",
        cause: Cause.fail(new FactoryError({ reason: "not_configured", message: "No verify." })),
      });
    }
    if (command.label === "closeItemOnMerge" && host.closeItemFails) {
      return Promise.resolve({
        _tag: "Failure",
        cause: Cause.fail(new FactoryError({ reason: "refused", message: "Refused here." })),
      });
    }
    // A start returns its delivery, which the section counts until the list holds it.
    const value = command.label === "start" ? delivery("delivery-started") : undefined;
    return Promise.resolve({ _tag: "Success", value });
  },
}));
vi.mock("../../state/pullRequests", async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  return {
    pullRequestEnvironment: {
      detail: () => Atom.make(AsyncResult.success(host.detail)).pipe(Atom.keepAlive),
    },
  };
});
vi.mock("../../components/pullRequest/usePullRequestActions", () => ({
  usePullRequestActionRunner: ({ headSha }: { headSha?: string }) => ({
    pendingAction: host.pendingAction,
    perform: (action: string, method: unknown) => {
      host.ran.push({ action, method, headSha });
      return Promise.resolve();
    },
  }),
  usePullRequestDefaultMergeMethodResolver: () => () => undefined,
}));
vi.mock("../../state/entities", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/entities")>()),
  useQuietThreadShell: () => host.thread,
  useProjects: () => host.projects,
}));
vi.mock("../work-management", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../work-management")>()),
  useOpenProjectSettings: () => host.openProjectSettings,
}));
// The barrel mock alone does not reach FactorySettingsLink, which then calls the real hook.
vi.mock("../work-management/projectSettingsLink", () => ({
  useOpenProjectSettings: () => host.openProjectSettings,
}));
vi.mock("./hooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./hooks")>()),
  useWorkSourceTakesDone: (_environmentId: unknown, _projectId: unknown, sourceId: unknown) =>
    sourceId === null ? null : host.sourceTakesDone,
}));
vi.mock("../../components/ui/toast", () => ({
  toastManager: { add: (toast: unknown) => host.toasts.push(toast) },
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => () => undefined }));
vi.mock("./FactoryQueueBlock", () => ({
  FactoryQueueBlock: (props: { cardOffersStart?: boolean }) => (
    <p data-card-offers-start={props.cardOffersStart}>Queue block</p>
  ),
  useFactoryQueueHeader: () => host.queueHeader,
}));
vi.mock("../../components/ui/button", () => ({
  Button: (props: object) => <button {...props} />,
}));
// The card's … menu, flat: its items are buttons inside it, its trigger only names the menu.
vi.mock("../../components/ui/menu", () => ({
  Menu: ({ children }: { children: ReactNode }) => <div data-menu>{children}</div>,
  MenuPopup: ({ children }: { children: ReactNode }) => <>{children}</>,
  MenuTrigger: ({ render }: { render: ReactElement<{ "aria-label"?: string }> }) => (
    <span data-menu-trigger={render.props["aria-label"]} />
  ),
  MenuItem: ({ children, ...props }: { children: ReactNode }) => (
    <button data-menu-item {...props}>
      {children}
    </button>
  ),
}));
vi.mock("../../components/ui/spinner", () => ({ Spinner: () => <svg /> }));
vi.mock("../../components/ui/badge", () => ({
  Badge: ({ children, ...props }: { children: ReactNode }) => <span {...props}>{children}</span>,
}));
vi.mock("../../components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children?: ReactNode }) => children,
  TooltipPopup: () => null,
  TooltipTrigger: ({ render, children }: { render: ReactElement; children?: ReactNode }) =>
    cloneElement(render, {}, children),
}));
vi.mock("../../components/ui/alert-dialog", () => {
  const Part = ({ children }: { children: ReactNode }) => <>{children}</>;
  return {
    AlertDialog: ({ open, children }: { open: boolean; children: ReactNode }) =>
      open ? <div role="alertdialog">{children}</div> : null,
    AlertDialogPopup: Part,
    AlertDialogHeader: Part,
    AlertDialogFooter: Part,
    AlertDialogTitle: Part,
    AlertDialogDescription: Part,
    AlertDialogClose: Part,
  };
});

import { CancelDeliveryDialog } from "../list-rows";
import { FACTORY_ITEM_SECTION_TEST_ID, FactoryItemSection } from "./FactoryItemSection";

const environmentId = EnvironmentId.make("env-1");
const projectId = ProjectId.make("p1");
const itemRef = {
  sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
  itemId: WorkItemId.make("fd-7k3qa2"),
};

const delivery = (id: string, overrides: Partial<FactoryDelivery> = {}): FactoryDelivery => ({
  deliveryId: FactoryDeliveryId.make(id),
  projectId,
  itemRef,
  childIds: [],
  status: "running",
  rounds: { fix: 0, review: 0 },
  threads: {},
  receipts: [],
  reviews: [],
  stageRuns: [],
  createdAt: "2026-10-21T09:00:00.000Z",
  updatedAt: "2026-10-21T09:00:00.000Z",
  ...overrides,
});

let registry: AtomRegistry.AtomRegistry;
let renderer: ReactTestRenderer | undefined;

const keep = <A,>(value: A) => Atom.make(value).pipe(Atom.keepAlive);

beforeEach(() => {
  registry = AtomRegistry.make();
  destination.box.current = {
    connected: keep<ReadonlyArray<EnvironmentId>>([environmentId]),
    deliveries: keep<Destination["deliveries"] extends Atom.Writable<infer R> ? R : never>(
      AsyncResult.success({ deliveries: [delivery("delivery-a")] }),
    ),
    permitted: {
      start: keep(true),
      stop: keep(true),
      resume: keep(true),
      cancel: keep(true),
      closeItemOnMerge: keep(true),
      merge: keep(true),
      updatePlan: keep(true),
      approvePlan: keep(true),
      rejectPlan: keep(true),
      replan: keep(true),
    },
    sent: [],
  };
});

afterEach(async () => {
  await act(() => renderer?.unmount());
  renderer = undefined;
  destination.box.current = undefined;
  host.detail = undefined;
  host.thread = null;
  host.ran = [];
  host.projects = [];
  host.queueHeader = { queued: false, settingsLink: false };
  host.openProjectSettings.mockReset();
  host.startHangs = false;
  host.startNeedsSetup = false;
  host.pendingAction = null;
  host.record = undefined;
  host.sourceTakesDone = null;
  host.toasts = [];
  host.closeItemFails = false;
  host.settings = undefined;
});

async function mount(status?: "todo" | "in_progress", extra: object = {}, props: object = {}) {
  await act(() => {
    renderer = create(
      <RegistryContext.Provider value={registry}>
        <FactoryItemSection
          environmentId={environmentId}
          projectId={projectId}
          item={{
            ref: itemRef,
            key: "FD-12",
            ...(status === undefined ? {} : { status }),
            ...extra,
          }}
          {...props}
        />
      </RegistryContext.Provider>,
    );
  });
}

// A part hidden from assistive tech, such as a width sizer, is not part of what a node says.
const textOf = (node: ReactTestInstance): string =>
  node.children
    .map((child) =>
      typeof child === "string" ? child : child.props?.["aria-hidden"] ? "" : textOf(child),
    )
    .join("");
const root = () => {
  if (renderer === undefined) throw new Error("Not mounted.");
  return renderer.root;
};
const dialog = () => root().findAll((node) => node.props.role === "alertdialog")[0];
const buttons = (within: ReactTestInstance, label: string) =>
  within.findAll((node) => node.type === "button" && textOf(node) === label);
const press = (button: ReactTestInstance | undefined) => {
  if (button === undefined) throw new Error("No such button.");
  return act(async () => button.props.onClick());
};
/** Opens the cancel confirmation from the section's own control. */
const openCancel = () => press(buttons(root(), "Cancel delivery")[0]);
const confirmCancel = () => {
  const open = dialog();
  if (open === undefined) throw new Error("The confirmation is closed.");
  return press(buttons(open, "Cancel delivery")[0]);
};
const pipelineSettings = (start: "automatic" | "owner") => ({
  pipeline: { start, codeReview: true, reviewers: [], planApproval: "owner", merge: "owner" },
});
const change = <A,>(atom: Atom.Writable<A>, value: A) => act(() => registry.set(atom, value));

describe("Factory settings link", () => {
  const project = { id: projectId, environmentId };
  const header = () =>
    root().find((node) => node.type === "section" && node.props["aria-label"] === "Factory")
      .children[0]!;
  const withDelivery = (status: FactoryDelivery["status"]) =>
    change(
      destination.get().deliveries,
      AsyncResult.success({ deliveries: [delivery("delivery-a", { status })] }),
    );

  beforeEach(() => {
    host.projects = [{ id: ProjectId.make("p2"), environmentId }, project];
  });

  it.each(["running", "done"] as const)("is absent from a %s card", async (status) => {
    await mount("in_progress");
    await withDelivery(status);
    expect(buttons(root(), "Open Factory settings")).toEqual([]);
  });

  it.each([undefined, "review_changes_required", "run_ended"] as const)(
    "is absent from a card blocked by %s, which settings cannot change",
    async (blockReason) => {
      await mount("in_progress");
      await change(
        destination.get().deliveries,
        AsyncResult.success({
          deliveries: [
            delivery("delivery-a", {
              status: "blocked",
              ...(blockReason === undefined ? {} : { blockReason }),
            }),
          ],
        }),
      );
      expect(buttons(root(), "Resume")).toHaveLength(1);
      expect(buttons(root(), "Open Factory settings")).toEqual([]);
      expect(buttons(root(), "Open verify settings")).toEqual([]);
    },
  );

  it("is on a card blocked at verify, opening its verify settings", async () => {
    await mount("in_progress");
    await change(
      destination.get().deliveries,
      AsyncResult.success({
        deliveries: [
          delivery("delivery-a", {
            status: "blocked",
            blockReason: "verify_failed",
            stage: { name: "verify", kind: "command" },
          }),
        ],
      }),
    );
    expect(buttons(root(), "Open verify settings")).toHaveLength(1);
  });

  it("opens the project's Factory settings from the header once Deliver again was refused for setup", async () => {
    await mount("todo");
    await withDelivery("cancelled");
    expect(buttons(root(), "Open Factory settings")).toEqual([]);
    host.startNeedsSetup = true;
    await press(buttons(root(), "Deliver again")[0]);
    const link = buttons(header() as ReactTestInstance, "Open Factory settings");
    expect(link).toHaveLength(1);
    await press(link[0]);
    expect(host.openProjectSettings).toHaveBeenCalledWith(project, "factory");
  });

  it("is absent when the project is not known", async () => {
    host.projects = [{ id: ProjectId.make("p2"), environmentId }];
    await mount("todo");
    await withDelivery("cancelled");
    host.startNeedsSetup = true;
    await press(buttons(root(), "Deliver again")[0]);
    expect(buttons(root(), "Open Factory settings")).toEqual([]);
  });
});

describe("cancel confirmation", () => {
  it("is the shared cancel-delivery dialog, opened from the card's … menu", async () => {
    await mount();
    const cancel = buttons(root(), "Cancel delivery")[0]!;
    expect(cancel.props["data-menu-item"]).toBe(true);
    expect(
      root().findAll((node) => node.props["data-menu-trigger"] === "More delivery actions"),
    ).toHaveLength(1);
    await openCancel();
    const shared = root().findAllByType(CancelDeliveryDialog);
    expect(shared).toHaveLength(1);
    expect(shared[0]!.props).toMatchObject({ open: true, subject: "FD-12", family: "single" });
  });

  it("cancels the delivery it was opened for", async () => {
    await mount();
    await openCancel();
    expect(dialog()).toBeDefined();
    await confirmCancel();
    expect(destination.get().sent).toEqual([
      ["cancel", { environmentId, input: { deliveryId: "delivery-a" } }],
    ]);
    expect(dialog()).toBeUndefined();
  });

  it("closes, sending nothing, when another delivery replaces it", async () => {
    await mount();
    await openCancel();
    // Another client cancels delivery A and starts B while A's confirmation is open.
    await change(
      destination.get().deliveries,
      AsyncResult.success({
        deliveries: [
          delivery("delivery-b", { createdAt: "2026-10-21T10:00:00.000Z" }),
          delivery("delivery-a", { status: "cancelled" }),
        ],
      }),
    );
    expect(dialog()).toBeUndefined();
    expect(destination.get().sent).toEqual([]);
    // Cancelling B takes a confirmation of its own.
    await openCancel();
    await confirmCancel();
    expect(destination.get().sent).toEqual([
      ["cancel", { environmentId, input: { deliveryId: "delivery-b" } }],
    ]);
  });

  it.each([
    ["a delivery on its own", {}, FACTORY_CANCEL_TEXT.single],
    [
      "a parent, whose unapproved children end too",
      { childIds: [FactoryDeliveryId.make("child-1"), FactoryDeliveryId.make("child-2")] },
      FACTORY_CANCEL_TEXT.parent,
    ],
    [
      "a child, whose parent and unapproved siblings end too",
      { parentId: FactoryDeliveryId.make("parent-1") },
      FACTORY_CANCEL_TEXT.child,
    ],
  ] as const)("says what cancelling ends for %s", async (_name, family, text) => {
    await change(
      destination.get().deliveries,
      AsyncResult.success({ deliveries: [delivery("delivery-a", family)] }),
    );
    await mount();
    await openCancel();
    expect(textOf(dialog()!)).toContain(text);
    await confirmCancel();
    expect(destination.get().sent).toEqual([
      ["cancel", { environmentId, input: { deliveryId: "delivery-a" } }],
    ]);
  });

  it("closes, sending nothing, when cancelling would end more than it said", async () => {
    await mount();
    await openCancel();
    expect(textOf(dialog()!)).toContain(FACTORY_CANCEL_TEXT.single);
    // Another client approves the delivery's plan, which gives it child deliveries.
    await change(
      destination.get().deliveries,
      AsyncResult.success({
        deliveries: [delivery("delivery-a", { childIds: [FactoryDeliveryId.make("child-1")] })],
      }),
    );
    expect(dialog()).toBeUndefined();
    expect(destination.get().sent).toEqual([]);
    await openCancel();
    expect(textOf(dialog()!)).toContain(FACTORY_CANCEL_TEXT.parent);
    await confirmCancel();
    expect(destination.get().sent).toEqual([
      ["cancel", { environmentId, input: { deliveryId: "delivery-a" } }],
    ]);
  });

  it("closes when cancel stops being available, and stays closed when it returns", async () => {
    await mount();
    await openCancel();
    await change(destination.get().permitted.cancel, false);
    expect(dialog()).toBeUndefined();
    expect(buttons(root(), "Cancel delivery")).toEqual([]);
    await change(destination.get().permitted.cancel, true);
    expect(dialog()).toBeUndefined();

    await openCancel();
    // The environment drops into a reconnect's backoff.
    await change(destination.get().connected, []);
    expect(dialog()).toBeUndefined();
    expect(buttons(root(), "Cancel delivery")).toEqual([]);
    expect(destination.get().sent).toEqual([]);
  });
});

describe("deliver again", () => {
  it("is not offered on a done card, and stays on a cancelled one", async () => {
    await mount("todo");
    await change(
      destination.get().deliveries,
      AsyncResult.success({ deliveries: [delivery("delivery-a", { status: "done" })] }),
    );
    expect(buttons(root(), "Deliver again")).toEqual([]);
    await change(
      destination.get().deliveries,
      AsyncResult.success({ deliveries: [delivery("delivery-a", { status: "cancelled" })] }),
    );
    expect(buttons(root(), "Deliver again")).toHaveLength(1);
  });

  it("reads Delivering… and stays disabled while its start runs", async () => {
    await change(
      destination.get().deliveries,
      AsyncResult.success({ deliveries: [delivery("delivery-a", { status: "cancelled" })] }),
    );
    await mount();
    host.startHangs = true;
    await press(buttons(root(), "Deliver again")[0]);
    expect(buttons(root(), "Deliver again")).toEqual([]);
    const starting = buttons(root(), "Delivering…");
    expect(starting).toHaveLength(1);
    expect(starting[0]!.props.disabled).toBe(true);
    expect(destination.get().sent).toEqual([["start", { environmentId, input: { itemRef } }]]);
  });
});

describe("running delivery's stages", () => {
  const head = () =>
    root().find((node) => node.type === "section" && node.props["aria-label"] === "Factory")
      .children[0] as ReactTestInstance;
  const status = () => textOf(head());
  const stages = () =>
    root().findAll((node) => node.type === "ol" && node.props["aria-label"] === "Delivery stages");

  it("lists its stages under the card, marking the current one, with its start after the badge", async () => {
    await change(
      destination.get().deliveries,
      AsyncResult.success({
        deliveries: [
          delivery("delivery-a", {
            stage: { name: "verify", kind: "command" },
            stageRuns: [
              {
                stage: "author",
                attempt: 1,
                outcome: "passed",
                startedAt: "2026-10-21T09:00:00.000Z",
                finishedAt: "2026-10-21T09:02:00.000Z",
              },
              { stage: "verify", attempt: 1, outcome: null, startedAt: "2026-10-21T09:02:00.000Z" },
            ],
          }),
        ],
      }),
    );
    await mount("in_progress");
    const [list] = stages();
    if (list === undefined) throw new Error("No stage list.");
    const steps = list.findAll((node) => node.type === "li");
    expect(steps.map(textOf)).toEqual([
      "Author2m 0s",
      // The running stage says when it started.
      expect.stringMatching(/^Verify.+ago$/),
      "Review",
      "Pull request",
      "Merge",
    ]);
    expect(steps.map((step) => step.props["aria-current"])).toEqual([
      undefined,
      "step",
      undefined,
      undefined,
      undefined,
    ]);
    expect(head().find((node) => node.type === "time").props.dateTime).toBe(
      "2026-10-21T09:00:00.000Z",
    );
  });

  it("says how long it took once its pull request is open, and lists only the stages it reached once it ended", async () => {
    const opened = {
      pullRequest: { number: 135, url: "https://example.test/pull/135" },
      stageRuns: [
        {
          stage: "pr" as const,
          attempt: 1,
          outcome: "passed" as const,
          startedAt: "2026-10-21T09:03:00.000Z",
          finishedAt: "2026-10-21T09:04:10.000Z",
        },
      ],
    };
    await change(
      destination.get().deliveries,
      AsyncResult.success({
        deliveries: [
          delivery("delivery-a", {
            status: "pr_open",
            stage: { name: "follow_through", kind: "pr" },
            ...opened,
          }),
        ],
      }),
    );
    await mount("in_progress");
    expect(status()).toContain("took 4m 10s");
    expect(stages()).toHaveLength(1);
    await change(
      destination.get().deliveries,
      AsyncResult.success({
        deliveries: [delivery("delivery-a", { status: "done", ...opened })],
      }),
    );
    expect(
      stages()[0]!
        .findAll((node) => node.type === "li")
        .map(textOf),
    ).toEqual(["Author", "Verify", "Review", "Pull request#1351m 10s", "Merge"]);
    expect(status()).not.toContain("took");
  });
});

/** The delivery's Details fold, its folded record kept in the document. */
const detailsFold = () =>
  root().find(
    (node) =>
      node.props["data-fd-fold"] !== undefined &&
      node.findAll(
        (child) => child.props["aria-expanded"] !== undefined && textOf(child) === "Details",
      ).length > 0,
  );

describe("queued after an ended delivery", () => {
  const cancelled = () =>
    change(
      destination.get().deliveries,
      AsyncResult.success({ deliveries: [delivery("delivery-a", { status: "cancelled" })] }),
    );
  const sentence = "whether its branch and worktree stay";
  const status = () =>
    textOf(
      root().find((node) => node.type === "section" && node.props["aria-label"] === "Factory")
        .children[0] as ReactTestInstance,
    );

  const outsideDetails = () => {
    return textOf(root()).replace(textOf(detailsFold()), "");
  };

  it("heads the card with the ended delivery's status, its sentence under Details", async () => {
    await mount("todo");
    await cancelled();
    expect(status()).toContain("Cancelled");
    expect(status()).not.toContain("Queued");
    expect(outsideDetails()).not.toContain(sentence);
    expect(textOf(detailsFold())).toContain(sentence);
  });

  it("heads the card with Queued and drops the ended delivery's sentence once queued", async () => {
    host.queueHeader = { queued: true, settingsLink: false };
    await mount("todo");
    await cancelled();
    expect(status()).toContain("Queued");
    expect(status()).not.toContain("Cancelled");
    expect(outsideDetails()).not.toContain(sentence);
    expect(textOf(root())).toContain("Queue block");
    expect(textOf(root())).toContain("Details");
  });

  const queueBlock = () =>
    root().find((node) => node.type === "p" && textOf(node) === "Queue block");

  it("tells its queue block the card offers the start after a cancelled delivery", async () => {
    host.queueHeader = { queued: true, settingsLink: false };
    await mount("todo");
    await cancelled();
    expect(buttons(root(), "Deliver again")).toHaveLength(1);
    expect(queueBlock().props["data-card-offers-start"]).toBe(true);
  });

  it("tells its queue block the card does not offer the start after a done delivery", async () => {
    host.queueHeader = { queued: true, settingsLink: false };
    await mount("todo");
    await change(
      destination.get().deliveries,
      AsyncResult.success({ deliveries: [delivery("delivery-a", { status: "done" })] }),
    );
    expect(buttons(root(), "Deliver again")).toEqual([]);
    expect(queueBlock().props["data-card-offers-start"]).toBe(false);
  });
});

describe("a cancelled delivery that holds its item out of the queue", () => {
  const held = {
    nativeStatus: null,
    assignee: null,
    held: { ended: "delivery", outcome: "stopped", at: "2026-10-21T09:10:00.000Z" },
  };
  const cancelledInAuthor = () =>
    change(
      destination.get().deliveries,
      AsyncResult.success({
        deliveries: [
          delivery("delivery-a", { status: "cancelled", stage: { name: "author", kind: "agent" } }),
        ],
      }),
    );
  const header = () =>
    textOf(
      root().find((node) => node.type === "section" && node.props["aria-label"] === "Factory")
        .children[0] as ReactTestInstance,
    );

  it("says it is out of the queue and leads with Queue, which releases the result", async () => {
    host.settings = {
      pipeline: {
        start: "automatic",
        codeReview: true,
        reviewers: [],
        planApproval: "owner",
        merge: "owner",
      },
    };
    const released: Array<string> = [];
    await mount(
      "todo",
      { ...held, labels: ["autopilot"] },
      { onReleaseResult: (title: string) => released.push(title) },
    );
    await cancelledInAuthor();
    expect(header()).toContain("Cancelled");
    expect(header()).toContain(", in Author");
    expect(textOf(root())).toContain("Out of the queue until you queue or deliver it again.");
    expect(buttons(root(), "Deliver again")).toEqual([]);
    expect(buttons(root(), "Deliver now")).toHaveLength(1);
    await press(buttons(root(), "Queue")[0]);
    expect(released).toEqual(["FD-12 queued again"]);
    expect(destination.get().sent).toEqual([]);
  });

  it("offers Deliver again alone without the queue label or automatic start", async () => {
    host.settings = {
      pipeline: {
        start: "automatic",
        codeReview: true,
        reviewers: [],
        planApproval: "owner",
        merge: "owner",
      },
    };
    await mount("todo", { ...held, labels: [] }, { onReleaseResult: () => undefined });
    await cancelledInAuthor();
    expect(textOf(root())).toContain("Out of the queue until you queue or deliver it again.");
    expect(buttons(root(), "Queue")).toEqual([]);
    expect(buttons(root(), "Deliver now")).toEqual([]);
    expect(buttons(root(), "Deliver again")).toHaveLength(1);
  });
});

describe("while the deliveries load", () => {
  const byTestId = () =>
    root().findAll(
      (node) =>
        typeof node.type === "string" && node.props["data-testid"] === FACTORY_ITEM_SECTION_TEST_ID,
    );

  const pending = () => change(destination.get().deliveries, AsyncResult.initial(true));
  const skeletons = () =>
    root().findAll((node) => node.props["data-fd-state"] === "section-loading");
  const factoryLink = { threadId: ThreadId.make("thread-author"), origin: "factory" };

  it("holds the section's place with a skeleton, then draws the section there", async () => {
    host.settings = pipelineSettings("automatic");
    await mount("todo", { links: [], labels: [] });
    await change(destination.get().deliveries, AsyncResult.initial(true));
    const [skeleton] = byTestId();
    expect(skeleton?.props["data-fd-state"]).toBe("section-loading");

    await change(destination.get().deliveries, AsyncResult.success({ deliveries: [] }));
    const [section] = byTestId();
    expect(section?.type).toBe("section");
    expect(textOf(section!)).toContain("Queue block");
  });

  it("holds no place on a To do item with nothing to queue and no thread from Factory", async () => {
    host.settings = pipelineSettings("owner");
    await mount("todo", { links: [], labels: [] });
    await pending();
    expect(skeletons()).toEqual([]);
  });

  it("holds no place on an item that will show no section: not To do, no thread from Factory", async () => {
    await mount("in_progress", {
      links: [{ threadId: ThreadId.make("thread-own") }],
    });
    await pending();
    expect(skeletons()).toEqual([]);
  });

  it("holds no place on a To do item without the start grant and no thread from Factory", async () => {
    await mount("todo", { links: [] });
    await change(destination.get().permitted.start, false);
    await pending();
    expect(skeletons()).toEqual([]);
  });

  it("holds the place of an item Factory linked a thread to, whatever its status", async () => {
    await mount("in_progress", { links: [factoryLink] });
    await pending();
    expect(skeletons()).toHaveLength(1);
  });

  it("drops the skeleton once the read fails", async () => {
    await mount("todo");
    await change(
      destination.get().deliveries,
      AsyncResult.failure(Cause.die(new Error("offline"))),
    );
    expect(root().findAll((node) => node.props["data-fd-state"] === "section-loading")).toEqual([]);
  });
});

describe("first delivery", () => {
  const undelivered = () =>
    change(destination.get().deliveries, AsyncResult.success({ deliveries: [] }));

  const automatic = pipelineSettings("automatic");
  const sections = () =>
    root().findAll(
      (node) =>
        node.type === "section" && node.props["data-testid"] === FACTORY_ITEM_SECTION_TEST_ID,
    );
  // The button mock passes `variant` through; a button without one, or `default`, is filled.
  const filled = () =>
    root().findAll(
      (node) =>
        node.type === "button" &&
        (node.props.variant === undefined || node.props.variant === "default"),
    );
  const holdOf = async () => {
    let answer: unknown;
    let holder: ReactTestRenderer | undefined;
    await act(() => {
      holder = create(
        <RegistryContext.Provider value={registry}>
          <FactoryItemSection.Hold
            environmentId={environmentId}
            projectId={projectId}
            item={{ ref: itemRef, status: "todo", labels: [] }}
          >
            {(hold) => {
              answer = hold;
              return null;
            }}
          </FactoryItemSection.Hold>
        </RegistryContext.Provider>,
      );
    });
    await act(() => holder?.unmount());
    return answer as { readonly offersStart: boolean } | null;
  };

  it("offers no Deliver and no filled button on a To do item never delivered, leaving Work's Start to lead", async () => {
    host.settings = automatic;
    await mount("todo", { labels: [] });
    await undelivered();
    expect(sections()).toHaveLength(1);
    expect(buttons(root(), "Deliver")).toEqual([]);
    expect(filled()).toEqual([]);
    expect((await holdOf())?.offersStart).toBe(false);
  });

  it("shows the queue block while automatic start is on", async () => {
    host.settings = automatic;
    await mount("todo", { labels: [] });
    await undelivered();
    expect(textOf(sections()[0]!)).toContain("Queue block");
  });

  it("renders no section while automatic start is off and the item carries no queue label", async () => {
    host.settings = pipelineSettings("owner");
    await mount("todo", { labels: [] });
    await undelivered();
    expect(sections()).toEqual([]);
    expect(textOf(root())).not.toContain("Factory");
  });

  it("still says a queued item will not start while automatic start is off", async () => {
    host.settings = pipelineSettings("owner");
    await mount("todo", { labels: ["autopilot"] });
    await undelivered();
    expect(textOf(sections()[0]!)).toContain("Queue block");
  });

  it("offers no Deliver on an item that is not To do", async () => {
    await mount("in_progress");
    await undelivered();
    expect(buttons(root(), "Deliver")).toEqual([]);
    expect(textOf(root())).not.toContain("Factory");
  });

  it("offers no Deliver without the start grant", async () => {
    await mount("todo");
    await undelivered();
    await change(destination.get().permitted.start, false);
    expect(buttons(root(), "Deliver")).toEqual([]);
  });
});

describe("merge", () => {
  const url = "https://github.com/acme/app/pull/42";
  const HEAD = "0123456789abcdef0123456789abcdef01234567";
  const mergeable = (overrides: object = {}) => ({
    provider: "github",
    number: 42,
    url,
    state: "open",
    isDraft: false,
    mergeability: "mergeable",
    headSha: HEAD,
    checks: [{ name: "ci", status: "success" }],
    capabilities: { actions: ["merge"], mergeMethods: ["squash"] },
    viewerPermissions: { actions: ["merge"] },
    mergeCapabilities: { merge: false, squash: true, rebase: false, "fast-forward": false },
    ...overrides,
  });

  beforeEach(() => {
    destination.box.current = {
      ...destination.get(),
      deliveries: keep<Destination["deliveries"] extends Atom.Writable<infer R> ? R : never>(
        AsyncResult.success({
          deliveries: [
            delivery("delivery-a", {
              status: "pr_open",
              proceeding: false,
              pullRequest: { number: 42, url, threadId: ThreadId.make("thread-1") },
            }),
          ],
        }),
      ),
    };
    host.thread = {
      pullRequests: [{ host: "github.com", repository: "acme/app", number: 42, url }],
    };
  });

  const openPullRequest = () =>
    root().findAll(
      (node) =>
        node.type === "button" &&
        (textOf(node).includes("Open pull request") ||
          node.props["aria-label"] === "Open pull request"),
    )[0];

  it("offers Merge first, with Open pull request outlined", async () => {
    host.detail = mergeable();
    await mount();
    const merge = buttons(root(), "Merge");
    expect(merge).toHaveLength(1);
    const all = root().findAll((node) => node.type === "button");
    expect(all.indexOf(merge[0]!)).toBeLessThan(all.indexOf(openPullRequest()!));
    expect(openPullRequest()?.props.variant).toBe("outline");
  });

  it("puts its buttons above the pull request's one line, with Cancel delivery last in the row", async () => {
    host.detail = mergeable();
    await mount();
    const card = root().findAll(
      (node) => node.props["aria-label"] === "What this delivery needs next",
    )[0]!;
    const sentence = card.findAll((node) => node.type === "p" && textOf(node) === "PR #42")[0]!;
    const merge = buttons(card, "Merge")[0]!;
    const order = card.findAll((node) => node === merge || node === sentence);
    expect(order).toEqual([merge, sentence]);
    let row = merge.parent!;
    while (row.type !== "div") row = row.parent!;
    const rowButtons = row.findAll((node) => node.type === "button");
    expect(rowButtons.length).toBeGreaterThan(2);
    expect(textOf(rowButtons.at(-1)!)).toBe("Cancel delivery");
    expect(openPullRequest()?.props.title).toBe("Open pull request");
    expect(textOf(openPullRequest()!)).toBe("");
  });

  it("keeps Merge at one width while it reads Merging…", async () => {
    host.detail = mergeable();
    host.pendingAction = "merge";
    await mount();
    const merge = root().findAll(
      (node) => node.type === "button" && textOf(node).startsWith("Merging…"),
    )[0]!;
    const [shown, sizer] = merge.findAll(
      (node) => node.type === "span" && node.props.className?.includes("col-start-1"),
    );
    expect(sizer).toBeDefined();
    expect(textOf(shown!)).toBe("Merging…");
    // Both labels share one grid cell, so the button keeps the wider label's width.
    expect(shown!.props.className).toContain("row-start-1");
    expect(sizer!.props.className).toContain("row-start-1");
    expect(sizer!.props.className).toContain("invisible");
    expect(sizer!.props["aria-hidden"]).toBe(true);
    expect(textOf(sizer!)).toBe("Merge");
  });

  it("confirms, then sends one merge pinned to the head it opened on", async () => {
    host.detail = mergeable();
    await mount();
    await press(buttons(root(), "Merge")[0]);
    expect(textOf(dialog()!)).toContain("#42");
    expect(textOf(dialog()!)).toContain("squash");
    expect(host.ran).toEqual([]);
    await press(buttons(dialog()!, "Merge")[0]);
    expect(host.ran).toEqual([{ action: "merge", method: "squash", headSha: HEAD }]);
    expect(dialog()).toBeUndefined();
  });

  describe("and mark done", () => {
    const settable = {
      invalid: null,
      capabilities: { statuses: ["todo", "in_progress", "done"], fields: [], comment: false },
    };

    it("asks for the item done on merge, then sends the same merge", async () => {
      host.detail = mergeable();
      host.sourceTakesDone = true;
      await mount("in_progress", settable);
      await press(buttons(root(), "Merge")[0]);
      expect(textOf(dialog()!)).toContain(
        "Merges #42 using squash and marks FD-12 done when the merge lands.",
      );
      expect(buttons(dialog()!, "Merge")).toHaveLength(1);
      expect(buttons(dialog()!, "Merge only")).toEqual([]);
      expect(buttons(dialog()!, "Merge and mark done")).toEqual([]);
      await press(buttons(dialog()!, "Merge")[0]);
      expect(destination.get().sent).toEqual([
        ["closeItemOnMerge", { environmentId, input: { deliveryId: "delivery-a" } }],
      ]);
      expect(host.ran).toEqual([{ action: "merge", method: "squash", headSha: HEAD }]);
      expect(dialog()).toBeUndefined();
    });

    it("still merges when the item cannot be asked done, and shows why", async () => {
      host.detail = mergeable();
      host.sourceTakesDone = true;
      host.closeItemFails = true;
      await mount("in_progress", settable);
      await press(buttons(root(), "Merge")[0]);
      await press(buttons(dialog()!, "Merge")[0]);
      expect(host.ran).toEqual([{ action: "merge", method: "squash", headSha: HEAD }]);
      // Through Work's toast helper, which adds its own layout data.
      expect(host.toasts).toEqual([
        expect.objectContaining({
          type: "error",
          title: "FD-12 will not be marked done on merge",
          description: "Refused here.",
        }),
      ]);
    });

    it.each([
      ["its source takes no done", false, settable],
      ["its source is not known", null, settable],
      ["the item cannot be read", true, { ...settable, invalid: { code: "x", message: "Bad." } }],
    ] as const)("only merges when %s", async (_name, takesDone, item) => {
      host.detail = mergeable();
      host.sourceTakesDone = takesDone;
      await mount("in_progress", item);
      await press(buttons(root(), "Merge")[0]);
      expect(textOf(dialog()!)).toContain("This merges #42 using squash.");
      expect(buttons(dialog()!, "Merge")).toHaveLength(1);
      await press(buttons(dialog()!, "Merge")[0]);
      expect(destination.get().sent).toEqual([]);
      expect(host.ran).toEqual([{ action: "merge", method: "squash", headSha: HEAD }]);
    });
  });

  it("offers no merge while checks are pending, and the card stays as it was", async () => {
    host.detail = mergeable({ checks: [{ name: "ci", status: "pending" }] });
    await mount();
    expect(buttons(root(), "Merge")).toEqual([]);
    expect(openPullRequest()?.props.variant).not.toBe("outline");
  });
});

describe("a delivery across several repositories", () => {
  const author = ThreadId.make("thread-author");
  const pr = (name: string, number: number, outcome?: "merged") => ({
    number,
    url: `https://github.com/acme/${name}/pull/${number}`,
    threadId: author,
    ...(outcome === undefined ? {} : { outcome }),
  });
  const repository = (
    path: string,
    overrides: Partial<NonNullable<FactoryDelivery["repositories"]>[number]> = {},
  ) => ({ path, name: path, submodule: false, baseBranch: "main", changed: true, ...overrides });
  /** Three changed repositories, listed by path as the server sends them, and one unchanged. */
  const workspace = (
    overrides: Partial<FactoryDelivery> = {},
    merged: ReadonlyArray<string> = [],
  ): FactoryDelivery =>
    delivery("delivery-a", {
      status: "pr_open",
      proceeding: false,
      pullRequest: pr("web", 8),
      repositories: [
        repository("api", {
          pullRequest: pr("api", 3, merged.includes("api") ? "merged" : undefined),
        }),
        repository("docs", { changed: false }),
        repository("libs/shared", {
          name: "shared",
          pullRequest: pr("shared", 5, merged.includes("shared") ? "merged" : undefined),
        }),
        repository("web", {
          pullRequest: pr("web", 8, merged.includes("web") ? "merged" : undefined),
        }),
      ],
      ...overrides,
    });
  const show = (shown: FactoryDelivery) =>
    change(destination.get().deliveries, AsyncResult.success({ deliveries: [shown] }));
  /** Each line of the repositories list, as it reads. */
  const listed = () =>
    root()
      .findAll(
        (node) => node.type === "ol" && node.props["aria-label"] === "Pull requests by repository",
      )
      .flatMap((list) => list.findAll((node) => node.type === "li").map(textOf));
  const mergeable = {
    provider: "github",
    number: 8,
    url: "https://github.com/acme/web/pull/8",
    state: "open",
    isDraft: false,
    mergeability: "mergeable",
    headSha: "0123456789abcdef0123456789abcdef01234567",
    checks: [{ name: "ci", status: "success" }],
    capabilities: { actions: ["merge"], mergeMethods: ["squash"] },
    viewerPermissions: { actions: ["merge"] },
    mergeCapabilities: { merge: false, squash: true, rebase: false, "fast-forward": false },
  };

  beforeEach(() => {
    host.detail = mergeable;
    host.settings = {
      ...pipelineSettings("owner"),
      repositoryMergeOrder: ["web", "libs/shared"],
    };
    host.thread = {
      pullRequests: [{ host: "github.com", repository: "acme/web", number: 8, url: mergeable.url }],
    };
  });

  it("lists each changed repository's name, pull request and state, in the project's merge order", async () => {
    await mount("in_progress");
    await show(workspace({}, ["api"]));
    expect(listed()).toEqual(["web#8open", "shared#5open", "api#3merged"]);
    const links = root().findAll(
      (node) => node.type === "a" && node.props.href === "https://github.com/acme/shared/pull/5",
    );
    expect(links.map(textOf)).toEqual(["#5"]);
  });

  it("merges them all with one Merge, whose confirmation names those left in order", async () => {
    await mount("in_progress");
    await show(workspace({}, ["api"]));
    expect(buttons(root(), "Merge")).toHaveLength(1);
    await press(buttons(root(), "Merge")[0]);
    expect(textOf(dialog()!)).toContain(
      "Factory merges web #8, then shared #5, in that order and none unless all can. If one fails to merge, Factory stops there and the rest stay open.",
    );
    await press(buttons(dialog()!, "Merge")[0]);
    expect(destination.get().sent).toEqual([
      ["merge", { environmentId, input: { deliveryId: "delivery-a" } }],
    ]);
    // Never the host's merge of the one pull request the card links.
    expect(host.ran).toEqual([]);
  });

  it("says, half merged, which merged, which failed and why and which were not tried, and Resume goes on", async () => {
    const stopped =
      "Factory could not merge the pull request. #5 in repository shared was not merged: Required status check is expected. Merged: #8 in repository web. Not tried: #3 in repository api. Merge the rest yourself, or Resume to try again.";
    await mount("in_progress");
    await show(
      workspace({ status: "blocked", blockReason: "effect_failed", needsYou: stopped }, ["web"]),
    );
    expect(listed()).toEqual(["web#8merged", "shared#5open", "api#3open"]);
    const card = root().findAll(
      (node) => node.type === "div" && node.props["aria-label"] === "What this delivery needs next",
    )[0]!;
    expect(card.findAll((node) => node.type === "p" && textOf(node) === stopped)).toHaveLength(1);
    await press(buttons(card, "Resume")[0]);
    expect(destination.get().sent).toEqual([
      ["resume", { environmentId, input: { deliveryId: "delivery-a" } }],
    ]);
  });

  it("lists nothing for a delivery of one repository, whose card names its pull request", async () => {
    await mount("in_progress");
    await show(
      delivery("delivery-a", { status: "pr_open", proceeding: false, pullRequest: pr("web", 8) }),
    );
    expect(root().findAll((node) => node.type === "p" && textOf(node) === "PR #8")).toHaveLength(1);
    expect(listed()).toEqual([]);
    expect(
      root().findAll((node) => node.props["aria-label"] === "Pull requests by repository"),
    ).toEqual([]);
  });
});

describe("blocked delivery", () => {
  beforeEach(() => {
    host.projects = [{ id: projectId, environmentId }];
    host.record = delivery("delivery-a", {
      status: "blocked",
      blockLog: { text: "verify failed", cut: true },
    });
    destination.box.current = {
      ...destination.get(),
      deliveries: keep<Destination["deliveries"] extends Atom.Writable<infer R> ? R : never>(
        AsyncResult.success({
          deliveries: [delivery("delivery-a", { status: "blocked", needsYou: "Fix the check." })],
        }),
      ),
    };
  });

  it("puts Open verify settings in the card's button row, above the log, with Cancel last", async () => {
    blockedAtVerify({ blockReason: "verify_failed", needsYou: "Fix the check." });
    await mount();
    const card = root().findAll(
      (node) => node.type === "div" && node.props["aria-label"] === "What this delivery needs next",
    )[0]!;
    const settings = buttons(card, "Open verify settings");
    expect(settings).toHaveLength(1);
    let row = settings[0]!.parent!;
    while (row.type !== "div") row = row.parent!;
    expect(row.parent).toBe(card);
    const labels = row.findAll((node) => node.type === "button").map(textOf);
    expect(labels.indexOf("Resume")).toBeGreaterThanOrEqual(0);
    expect(labels.indexOf("Resume")).toBeLessThan(labels.indexOf("Open verify settings"));
    expect(labels.at(-1)).toBe("Cancel delivery");
    const log = card.findAll((node) => node.type === "pre")[0]!;
    expect(textOf(log)).toBe("verify failed");
    expect(card.findAll((node) => node === row || node === log)).toEqual([row, log]);
    expect(textOf(card)).toContain("Only the end of the output is shown.");
    // Every button in the card sits in the one row; the log carries none of its own.
    expect(card.findAll((node) => node.type === "button")).toEqual(
      row.findAll((node) => node.type === "button"),
    );
    expect(buttons(root(), "Open verify settings")).toHaveLength(1);
  });

  it("reads top-down: the reason, then the buttons, then the stages under the card", async () => {
    await mount();
    const card = root().findAll(
      (node) => node.props["aria-label"] === "What this delivery needs next",
    )[0]!;
    const strip = root().findAll(
      (node) => node.type === "ol" && node.props["aria-label"] === "Delivery stages",
    )[0]!;
    const reason = card.findAll(
      (node) => node.type === "p" && textOf(node) === "Fix the check.",
    )[0]!;
    const resume = buttons(card, "Resume")[0]!;
    expect(root().findAll((node) => node === strip || node === reason || node === resume)).toEqual([
      reason,
      resume,
      strip,
    ]);
  });

  const blockedAtVerify = (overrides: Partial<FactoryDelivery>) => {
    destination.box.current = {
      ...destination.get(),
      deliveries: keep<Destination["deliveries"] extends Atom.Writable<infer R> ? R : never>(
        AsyncResult.success({
          deliveries: [
            delivery("delivery-a", {
              status: "blocked",
              stage: { name: "verify", kind: "command" },
              needsYou: "Verify failed.",
              ...overrides,
            }),
          ],
        }),
      ),
    };
  };
  const variantOf = (label: string) => buttons(root(), label)[0]?.props.variant;

  it.each([{ blockReason: "verify_failed" }, { blockReason: "repeated_failure" }] as const)(
    "opens Open verify settings at the verify command when $blockReason blocked it at verify",
    async ({ blockReason }) => {
      blockedAtVerify({ blockReason });
      await mount();
      expect(buttons(root(), "Open Factory settings")).toHaveLength(0);
      await press(buttons(root(), "Open verify settings")[0]);
      expect(host.openProjectSettings).toHaveBeenCalledWith(host.projects[0], "factory-verify");
    },
  );

  it("fills Open verify settings while Resume would run the same command on the same commit", async () => {
    blockedAtVerify({
      blockReason: "repeated_failure",
      verifyBlock: { sameHead: true, commandChanged: false, savedAt: "2026-10-21T09:00:00.000Z" },
    });
    await mount();
    expect(variantOf("Open verify settings")).toBe("default");
    expect(variantOf("Resume")).toBe("outline");
    const card = root().findAll(
      (node) => node.props["aria-label"] === "What this delivery needs next",
    )[0]!;
    expect(textOf(card)).toContain("Resume would run the same command on the same commit.");
    expect(textOf(card)).not.toContain("Resume forgets the repeat");
    expect(textOf(root())).toContain("Resume forgets the repeat");
  });

  it("fills Resume and names the saved command once the verify command changed", async () => {
    host.settings = {
      verifyCommand: { executable: "npm", args: ["test"] },
      pipeline: {
        start: "owner",
        codeReview: true,
        reviewers: [],
        planApproval: "owner",
        merge: "owner",
      },
    };
    blockedAtVerify({
      blockReason: "repeated_failure",
      verifyBlock: { sameHead: true, commandChanged: true, savedAt: "2020-01-01T00:00:00.000Z" },
    });
    await mount();
    expect(variantOf("Resume")).toBe("default");
    expect(variantOf("Open verify settings")).toBe("outline");
    expect(textOf(root())).toMatch(/The verify command changed \d+d ago\. Resume runs npm test\./);
    expect(textOf(root())).not.toContain("Resume would run the same command");
  });

  it.each(["unsupported_stage", "allowance_exhausted"] as const)(
    "outlines Resume, which cannot move a delivery blocked by %s",
    async (blockReason) => {
      blockedAtVerify({ blockReason, stage: { name: "review", kind: "agent" } });
      await mount();
      expect(variantOf("Resume")).toBe("outline");
      expect(buttons(root(), "Cancel delivery")).toHaveLength(1);
      expect(buttons(root(), "Open Factory settings")).toEqual([]);
    },
  );

  it("holds at most one filled button, outlining Open pull request beside a filled Resume", async () => {
    blockedAtVerify({
      blockReason: "run_ended",
      stage: { name: "author", kind: "agent" },
      pullRequest: { number: 42, url: "https://github.com/acme/app/pull/42" },
    });
    await mount();
    const card = root().findAll(
      (node) => node.type === "div" && node.props["aria-label"] === "What this delivery needs next",
    )[0]!;
    const filled = card.findAll(
      (node) =>
        node.type === "button" &&
        node.props.size !== undefined &&
        (node.props.variant ?? "default") === "default",
    );
    expect(filled.map(textOf)).toEqual(["Resume"]);
    const openPullRequest = card.find(
      (node) => node.type === "button" && node.props["aria-label"] === "Open pull request",
    );
    expect(openPullRequest.props.variant).toBe("outline");
  });

  it("keeps Resume filled beside Cancel when its run ended", async () => {
    blockedAtVerify({ blockReason: "run_ended", stage: { name: "author", kind: "agent" } });
    await mount();
    expect(variantOf("Resume")).toBe("default");
    const labels = root()
      .findAll((node) => node.props["aria-label"] === "What this delivery needs next")[0]!
      .findAll((node) => node.type === "button")
      .map(textOf);
    expect(labels).toEqual(["Resume", "Cancel delivery"]);
  });
});

describe("reviewer notes on a card ready for review", () => {
  const finding = (index: number) => ({
    id: `finding-${index}`,
    severity: "low" as const,
    required: false,
    blocking: false,
    file: `src/file${index}.ts`,
    line: index,
    detail: `Reviewer note ${index}.`,
  });
  const passed = (count: number, overrides: Partial<FactoryReviewSummary> = {}) => ({
    headSha: "0123456789abcdef0123456789abcdef01234567",
    verdict: "pass" as const,
    blocking: false,
    findings: { high: 0, medium: 0, low: count },
    reviewedAt: "2026-10-21T09:05:00.000Z",
    details: {
      findings: Array.from({ length: count }, (_, index) => finding(index + 1)),
      criteria: [],
      missingEvidence: [],
      omitted: { findings: 0, criteria: 0, missingEvidence: 0 },
    },
    ...overrides,
  });
  const ready: Partial<FactoryDelivery> = {
    status: "pr_open",
    proceeding: false,
    pullRequest: { number: 42, url: "https://github.com/acme/app/pull/42" },
  };
  const mountCard = async (
    reviews: ReadonlyArray<FactoryReviewSummary>,
    fields: Partial<FactoryDelivery>,
  ) => {
    destination.box.current = {
      ...destination.get(),
      deliveries: keep<Destination["deliveries"] extends Atom.Writable<infer R> ? R : never>(
        AsyncResult.success({
          deliveries: [delivery("delivery-a", { ...fields, reviews: [...reviews] })],
        }),
      ),
    };
    await mount();
    const card = root().find(
      (node) => node.props["aria-label"] === "What this delivery needs next",
    );
    const notes = card
      .findAll((node) => node.props["aria-label"] === "Reviewer notes")
      .map((node) => textOf(node));
    return { card: textOf(card), notes };
  };
  const mountReady = (
    reviews: ReadonlyArray<FactoryReviewSummary>,
    overrides: Partial<FactoryDelivery> = {},
  ) => mountCard(reviews, { ...ready, ...overrides });

  it("shows the last review's one note, with severity and location, above the summary line", async () => {
    const { card, notes } = await mountReady([passed(1)]);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain("The reviewer left 1 note for you.");
    expect(notes[0]).toContain("Nitsrc/file1.ts:1Reviewer note 1.");
    expect(notes[0]).toContain("Reviewer note 1.");
    expect(card.indexOf("Reviewer note 1.")).toBeLessThan(card.indexOf("review: 1 low"));
  });

  it("draws each note with the shared review row, Blocking for one that blocked the commit", async () => {
    const blocked = { ...finding(2), blocking: true };
    await mountReady([
      passed(1, {
        details: {
          findings: [finding(1), blocked],
          criteria: [],
          missingEvidence: [],
          omitted: { findings: 0, criteria: 0, missingEvidence: 0 },
        },
      }),
    ]);
    const list = root()
      .find((node) => node.props["aria-label"] === "Reviewer notes")
      .find((node) => node.type === "ul" && node.props["aria-label"] === "Review findings");
    const rows = list.findAll((node) => node.type === "li" && node.props["data-review-row"] === "");
    expect(
      rows.map((row) => {
        const badge = row.find((node) => node.props["data-review-badge"] !== undefined);
        return [textOf(badge), badge.props.variant];
      }),
    ).toEqual([
      ["Nit", "outline"],
      ["Blocking", "error"],
    ]);
    const button = rows[0]!.find((node) => node.type === "button");
    expect(button.props["aria-expanded"]).toBe(false);
    await act(async () => button.props.onClick());
    expect(
      list.findAll((node) => node.type === "button" && node.props["aria-expanded"] === true),
    ).toHaveLength(1);
  });

  it("shows only the last review's notes", async () => {
    const earlier = passed(2, {
      reviewedAt: "2026-10-21T09:01:00.000Z",
      headSha: "f".repeat(40),
    });
    const { notes } = await mountReady([earlier, passed(1)]);
    expect(notes[0]).toContain("The reviewer left 1 note for you.");
    expect(notes[0]).not.toContain("Reviewer note 2.");
  });

  it("shows nothing for a last review with no notes", async () => {
    const { card, notes } = await mountReady([passed(0)]);
    expect(notes).toEqual([]);
    expect(card).not.toContain("The reviewer left");
  });

  it("shows three of five notes and says how many more are under Details", async () => {
    const { notes } = await mountReady([passed(5)]);
    expect(notes[0]).toContain("The reviewer left 5 notes for you.");
    for (const index of [1, 2, 3]) expect(notes[0]).toContain(`Reviewer note ${index}.`);
    expect(notes[0]).not.toContain("Reviewer note 4.");
    expect(notes[0]).not.toContain("Reviewer note 5.");
    expect(notes[0]).toContain("2 more under Details");
  });

  it("shows no notes while the delivery is not ready for the owner's review", async () => {
    const { notes } = await mountReady([passed(1)], { proceeding: true });
    expect(notes).toEqual([]);
  });

  const blockedBy = (overrides: Partial<FactoryDelivery>): Partial<FactoryDelivery> => ({
    status: "blocked",
    needsYou: "The review required changes.",
    ...overrides,
  });

  it.each<[string, Partial<FactoryDelivery>]>([
    ["a review that required changes", { blockReason: "review_changes_required" }],
    [
      "a repeated failure at review",
      { blockReason: "repeated_failure", stage: { name: "review", kind: "agent" } },
    ],
  ])(
    "shows the last review's notes under the reason of a delivery blocked by %s",
    async (_name, overrides) => {
      const { card, notes } = await mountCard([passed(2)], blockedBy(overrides));
      expect(notes).toHaveLength(1);
      expect(notes[0]).toContain("The reviewer left 2 notes for you.");
      expect(notes[0]).toContain("Reviewer note 1.");
      expect(card.indexOf("The review required changes.")).toBeLessThan(
        card.indexOf("Reviewer note 1."),
      );
      expect(card).not.toContain("Read the findings");
    },
  );

  it("leads a blocked card with the owner's ask, above the stages, its notes folded under it", async () => {
    await mountCard(
      [passed(1)],
      blockedBy({
        blockReason: "owner_decision",
        stage: { name: "review", kind: "agent" },
        needsYou: [
          "The reviewer needs your decision to go on:",
          "- Criterion 1 (The workflow runs on push (main only)): Enable GitHub Actions on the repository and add the dependency secret",
          "Answer in a comment on the item, then Resume.",
        ].join("\n"),
      }),
    );
    const card = root().find(
      (node) => node.props["aria-label"] === "What this delivery needs next",
    );
    const text = textOf(card);
    const ask = "Enable GitHub Actions on the repository and add the dependency secret";
    const stages = textOf(
      root().find((node) => node.type === "ol" && node.props["aria-label"] === "Delivery stages"),
    );
    expect(text.indexOf(ask)).toBeGreaterThanOrEqual(0);
    expect(textOf(root()).indexOf(ask)).toBeLessThan(textOf(root()).indexOf(stages));
    const notes = card.find((node) => node.props["aria-label"] === "Reviewer notes");
    const fold = notes.findAll((node) => node.props["aria-expanded"] !== undefined)[0]!;
    expect(fold.props["aria-expanded"]).toBe(false);
    expect(textOf(fold)).toContain("The reviewer left 1 note for you.");
  });

  it("leads a card blocked with no ask with its action, then its reason", async () => {
    await mountCard([passed(1)], blockedBy({ blockReason: "review_changes_required" }));
    const text = textOf(
      root().find((node) => node.props["aria-label"] === "What this delivery needs next"),
    );
    const action = "Read the review, then Resume to verify and review again";
    expect(text.startsWith(action)).toBe(true);
    expect(text.indexOf("The review required changes.")).toBeGreaterThan(action.length - 1);
  });

  it("shows a token-scope block's command whole, with a button that copies it", async () => {
    const command = "gh auth refresh -h github.com -s workflow";
    await mountCard(
      [passed(1)],
      blockedBy({
        blockReason: "credential_scope",
        blockCommand: command,
        needsYou: `github.com refused the push. Run \`${command}\` on the machine that runs this project, then Resume.`,
      }),
    );
    const card = root().find(
      (node) => node.props["aria-label"] === "What this delivery needs next",
    );
    expect(textOf(card).startsWith(`Run \`${command}\`, then Resume`)).toBe(true);
    const copy = card.findAll(
      (node) => typeof node.type === "string" && node.props["aria-label"] === "Copy command",
    );
    expect(copy.length).toBe(1);
  });

  it.each<[string, Partial<FactoryDelivery>]>([
    ["a failed verify", { blockReason: "verify_failed" }],
    [
      "a repeated failure at verify",
      { blockReason: "repeated_failure", stage: { name: "verify", kind: "command" } },
    ],
  ])("shows no review notes on a delivery blocked by %s", async (_name, overrides) => {
    const { card, notes } = await mountCard([passed(2)], blockedBy(overrides));
    expect(notes).toEqual([]);
    expect(card).not.toContain("Reviewer note 1.");
  });
});

describe("the card says each thing once", () => {
  const url = "https://github.com/acme/app/pull/42";
  const showing = (overrides: Partial<FactoryDelivery>) =>
    change(
      destination.get().deliveries,
      AsyncResult.success({ deliveries: [delivery("delivery-a", overrides)] }),
    );
  const details = detailsFold;
  const card = () =>
    root().find((node) => node.props["aria-label"] === "What this delivery needs next");

  it.each<[string, Partial<FactoryDelivery>]>([
    ["blocked", { status: "blocked", needsYou: "Verify failed." }],
    ["waiting", { status: "waiting", needsYou: "Review the plan." }],
    [
      "ready for review",
      { status: "pr_open", proceeding: false, pullRequest: { number: 42, url } },
    ],
  ])("starts Details closed for a delivery %s", async (_name, overrides) => {
    await mount();
    await showing(overrides);
    const summary = details().findAll((node) => node.props["aria-expanded"] !== undefined)[0]!;
    expect(summary.props["aria-expanded"]).toBe(false);
  });

  it("shows a running delivery's badge and strip with no sentence under them", async () => {
    await mount();
    await showing({ status: "running", stage: { name: "author", kind: "agent" } });
    expect(textOf(card())).not.toContain("Factory is working");
    expect(textOf(card())).not.toContain("Nothing is needed from you.");
  });

  it("marks Merge automatic as the current step of a pull request that merges by itself", async () => {
    host.settings = {
      pipeline: {
        start: "owner",
        codeReview: true,
        reviewers: [],
        planApproval: "owner",
        merge: "automatic",
      },
    };
    await mount();
    await showing({ status: "pr_open", proceeding: true, pullRequest: { number: 42, url } });
    const steps = root()
      .find((node) => node.type === "ol" && node.props["aria-label"] === "Delivery stages")
      .findAll((node) => node.type === "li");
    expect(textOf(steps.at(-1)!)).toBe("Mergeautomatic");
    expect(steps.at(-1)!.props["aria-current"]).toBe("step");
    expect(textOf(card())).toContain("Merges by itself once the host allows it.");
    expect(textOf(card())).not.toContain("feedback");
    const open = card().find(
      (node) => node.type === "button" && node.props["aria-label"] === "Open pull request",
    );
    expect(open.props.size).toBe("icon-xs");
    expect(textOf(open)).toBe("");
  });

  it("renders no Rounds used block for a delivery that used none", async () => {
    await mount();
    await showing({ status: "running" });
    expect(textOf(details())).not.toContain("Rounds used");
    await showing({ status: "running", rounds: { fix: 1, review: 0 } });
    expect(textOf(details())).toContain("Rounds used");
  });
});

describe("a delivery's token usage", () => {
  const authorRun = {
    stage: "author" as const,
    attempt: 1,
    outcome: "passed" as const,
    startedAt: "2026-10-21T09:00:00.000Z",
    finishedAt: "2026-10-21T09:02:00.000Z",
  };
  const reviewRun = {
    stage: "review" as const,
    attempt: 1,
    outcome: "passed" as const,
    startedAt: "2026-10-21T09:02:00.000Z",
    finishedAt: "2026-10-21T09:03:00.000Z",
  };
  const usage = {
    inputTokens: 6_000_000,
    cachedInputTokens: 5_880_000,
    outputTokens: 23_000,
    peakContextTokens: 230_000,
  };
  const lines = () =>
    root()
      .find((node) => node.type === "ol" && node.props["aria-label"] === "Delivery stages")
      .findAll((node) => node.type === "li")
      .map(textOf);

  beforeEach(() => {
    // The listing carries no usage; the delivery's own read does.
    destination.box.current = {
      ...destination.get(),
      deliveries: keep<Destination["deliveries"] extends Atom.Writable<infer R> ? R : never>(
        AsyncResult.success({
          deliveries: [delivery("delivery-a", { stageRuns: [authorRun, reviewRun] })],
        }),
      ),
    };
  });

  it("shows a stage's usage on its line, none on a stage without, and the total under them", async () => {
    host.record = delivery("delivery-a", {
      stageRuns: [{ ...authorRun, usage }, reviewRun],
    });
    await mount();
    const [author, , review] = lines();
    expect(author).toContain("6.0M98%23k");
    expect(review).toBe("Review1m 0s");
    const total = root().find((node) => node.props["data-stage-total"] !== undefined);
    expect(textOf(total)).toContain("Total3m 0s6.0M98%23k");
    expect(textOf(detailsFold())).toContain("Highest context230k");
  });

  it("lists each attempt under the stage it worked for, with its thread's menu", async () => {
    const at = (minute: number) => `2026-10-21T09:${String(minute).padStart(2, "0")}:00.000Z`;
    const ran = (
      stage: "author" | "verify" | "repair" | "review",
      attempt: number,
      outcome: "passed" | "failed",
      start: number,
      thread?: string,
    ) => ({
      stage,
      attempt,
      outcome,
      startedAt: at(start),
      finishedAt: at(start + 1),
      ...(thread === undefined ? {} : { threadId: ThreadId.make(thread) }),
    });
    await change(
      destination.get().deliveries,
      AsyncResult.success({
        deliveries: [
          delivery("delivery-a", {
            stage: { name: "review", kind: "agent" },
            stageRuns: [
              ran("author", 1, "passed", 0, "author"),
              ran("verify", 1, "failed", 1),
              ran("repair", 1, "passed", 2, "author"),
              ran("verify", 2, "passed", 3),
              ran("review", 1, "passed", 4, "reviewer"),
            ],
          }),
        ],
      }),
    );
    await mount("in_progress");
    const under = root().find(
      (node) => node.type === "ol" && node.props["aria-label"] === "Verify",
    );
    expect(under.findAll((node) => node.type === "li").map(textOf)).toEqual([
      "VerifyFailed1m 0s",
      "RepairPassed1m 0s",
      "VerifyAttempt 2Passed1m 0s",
    ]);
    // Author, its repair and the review each open their thread; a command has none.
    expect(
      root().findAll(
        (node) => node.type === "button" && node.props["aria-label"] === "Open thread",
      ),
    ).toHaveLength(3);
  });
});

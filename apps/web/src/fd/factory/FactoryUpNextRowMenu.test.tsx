import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { FACTORY_AUTOPILOT_LABEL, FACTORY_NEEDS_OWNER_LABEL } from "@t3tools/contracts/fd/factory";
import {
  WorkItemId,
  type WorkItemSummary,
  WorkSourceId,
} from "@t3tools/contracts/fd/work-management";
import type { ReactElement, ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

// GT is initialized only in the browser; this resolves its hooks to English like `m()` does.
vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  const sourceGT = await (await import("gt-react/testing")).getGT();
  const passthrough = ({ children }: { children?: unknown }) => children ?? null;
  return { ...gt, useGT: () => sourceGT, useMessages: () => gt.mFallback, T: passthrough };
});

const host = vi.hoisted(() => ({
  /** Whether the shared Deliver rule lets the item start. */
  deliverable: true,
  /** What the panel's start path resolves to. */
  startFailure: null as { message: string; needsSetup: boolean } | null,
  started: [] as Array<unknown>,
  sent: [] as Array<readonly [unknown, unknown]>,
  toasts: [] as Array<{ title: string; undo: { run: () => Promise<boolean> } }>,
  /** The questions the confirmation asked, and what the owner answers. */
  asked: [] as Array<string>,
  confirms: true,
}));

vi.mock("../../localApi", () => ({
  readLocalApi: () => ({
    dialogs: {
      confirm: (question: string) => {
        host.asked.push(question);
        return Promise.resolve(host.confirms);
      },
    },
  }),
}));

vi.mock("./hooks", () => ({
  useFactoryDeliverState: () => ({
    destination: {
      supported: host.deliverable,
      planning: false,
      connected: true,
      startPermitted: true,
      deliveries: [],
      started: [],
    },
  }),
  useFactoryStart: () => (target: unknown) => {
    host.started.push(target);
    return Promise.resolve(host.startFailure);
  },
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: unknown) => (input: unknown) => {
    host.sent.push([command, input]);
    return Promise.resolve({ _tag: "Success", value: undefined });
  },
}));
vi.mock("../work-management", async () => ({
  removeWorkLabel: (await import("@t3tools/client-runtime/fd/work-management")).removeWorkLabel,
  workCommands: { updateItem: { name: "updateItem" } },
}));
vi.mock("../../components/ui/button", () => ({
  Button: (props: object) => <button {...props} />,
}));
vi.mock("../../components/ui/menu", () => {
  const Part = ({ children }: { children: ReactNode }) => <>{children}</>;
  return {
    Menu: Part,
    MenuPopup: Part,
    MenuTrigger: ({ render, children }: { render: ReactElement; children: ReactNode }) => (
      <>
        {render}
        {children}
      </>
    ),
    MenuItem: ({
      children,
      disabled,
      onClick,
    }: {
      children: ReactNode;
      disabled?: boolean;
      onClick?: () => void;
    }) => (
      <button type="button" data-menu-item disabled={disabled} onClick={onClick}>
        {children}
      </button>
    ),
  };
});

const { FactoryUpNextRowMenu } = await import("./FactoryUpNextRowMenu");
const { workCommands } = await import("../work-management");

const environmentId = EnvironmentId.make("environment-1");
const projectId = ProjectId.make("project-1");
const ref = {
  sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
  itemId: WorkItemId.make("id-fd-queued"),
};
const item = {
  ref,
  key: "fd-queued",
  title: "Queued item",
  labels: [FACTORY_AUTOPILOT_LABEL],
  invalid: null,
} as unknown as WorkItemSummary;

let renderer: ReactTestRenderer | undefined;
beforeEach(() => {
  host.deliverable = true;
  host.startFailure = null;
  host.started.length = 0;
  host.sent.length = 0;
  host.toasts.length = 0;
  host.asked.length = 0;
  host.confirms = true;
});
afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
});

const waitingOnOwner = {
  ...item,
  labels: [FACTORY_AUTOPILOT_LABEL, FACTORY_NEEDS_OWNER_LABEL],
} as WorkItemSummary;

const render = (removable = true, shownItem: WorkItemSummary = item) => {
  const errors: Array<string | null> = [];
  const opened: Array<true> = [];
  act(() => {
    renderer = create(
      <FactoryUpNextRowMenu
        environmentId={environmentId}
        projectId={projectId}
        item={shownItem}
        removable={removable}
        toasts={
          {
            add: (toast: (typeof host.toasts)[number]) => host.toasts.push(toast),
          } as never
        }
        onOpen={() => opened.push(true)}
        onError={(error) => errors.push(error)}
      />,
    );
  });
  return { root: renderer!.root, errors, opened };
};

const text = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(text).join("");
const items = (root: ReactTestInstance) =>
  root.findAll((node) => node.type === "button" && node.props["data-menu-item"] === true);
const itemNamed = (root: ReactTestInstance, name: string) =>
  items(root).find((node) => text(node) === name)!;

describe("FactoryUpNextRowMenu", () => {
  it("offers Open item, Deliver now and Remove from queue behind the row's … button", () => {
    const { root, opened } = render();
    expect(
      root.find((node) => node.type === "button" && node.props["aria-label"] !== undefined).props[
        "aria-label"
      ],
    ).toBe("More actions for fd-queued");
    expect(items(root).map(text)).toEqual(["Open item", "Deliver now", "Remove from queue"]);
    act(() => itemNamed(root, "Open item").props.onClick());
    expect(opened).toEqual([true]);
  });

  it("Deliver now starts the item through the panel's Deliver start path", async () => {
    const { root, errors } = render();
    await act(async () => itemNamed(root, "Deliver now").props.onClick());
    expect(host.started).toEqual([{ environmentId, projectId, itemRef: ref }]);
    expect(host.sent).toEqual([]);
    expect(errors.at(-1)).toBeNull();
  });

  it("shows why a start was refused", async () => {
    host.startFailure = { message: "No verify command", needsSetup: true };
    const { root, errors } = render();
    await act(async () => itemNamed(root, "Deliver now").props.onClick());
    expect(errors.at(-1)).toBe("No verify command");
  });

  it("offers no Deliver now while the shared Deliver rule refuses the item", () => {
    host.deliverable = false;
    const { root } = render();
    expect(items(root).map(text)).toEqual(["Open item", "Remove from queue"]);
  });

  it("Remove from queue sends the panel's queue toggle write and offers Undo", async () => {
    const { root, errors } = render();
    await act(async () => itemNamed(root, "Remove from queue").props.onClick());
    expect(host.sent).toEqual([
      [
        workCommands.updateItem,
        { environmentId, input: { ref, labels: { add: [], remove: [FACTORY_AUTOPILOT_LABEL] } } },
      ],
    ]);
    expect(host.started).toEqual([]);
    expect(errors.at(-1)).toBeNull();
    expect(host.toasts.map((toast) => toast.title)).toEqual(["fd-queued removed from the queue"]);
    await act(async () => void (await host.toasts[0]!.undo.run()));
    expect(host.sent.at(-1)).toEqual([
      workCommands.updateItem,
      { environmentId, input: { ref, labels: { add: [FACTORY_AUTOPILOT_LABEL], remove: [] } } },
    ]);
  });

  it("offers no Remove from queue where the session may not change the item's labels", () => {
    const { root } = render(false);
    expect(items(root).map(text)).toEqual(["Open item", "Deliver now"]);
  });

  it("offers an item waiting on its owner to let Factory start it, which takes that label off", async () => {
    const { root, errors } = render(true, waitingOnOwner);
    expect(items(root).map(text)).toEqual([
      "Open item",
      "Deliver now",
      "Let Factory start it",
      "Remove from queue",
    ]);
    await act(async () => itemNamed(root, "Let Factory start it").props.onClick());
    expect(host.sent).toEqual([
      [
        workCommands.updateItem,
        {
          environmentId,
          input: { ref, labels: { add: [], remove: [FACTORY_NEEDS_OWNER_LABEL] } },
        },
      ],
    ]);
    expect(errors.at(-1)).toBeNull();
    expect(host.toasts.map((toast) => toast.title)).toEqual(["fd-queued no longer waits on you"]);
    await act(async () => void (await host.toasts[0]!.undo.run()));
    expect(host.sent.at(-1)).toEqual([
      workCommands.updateItem,
      { environmentId, input: { ref, labels: { add: [FACTORY_NEEDS_OWNER_LABEL], remove: [] } } },
    ]);
  });

  it("asks before Deliver now of an item waiting on its owner, and starts nothing when declined", async () => {
    host.confirms = false;
    const { root } = render(true, waitingOnOwner);
    await act(async () => itemNamed(root, "Deliver now").props.onClick());
    expect(host.asked).toEqual(["This item waits on you. Deliver anyway?"]);
    expect(host.started).toEqual([]);

    host.confirms = true;
    await act(async () => itemNamed(root, "Deliver now").props.onClick());
    expect(host.started).toEqual([{ environmentId, projectId, itemRef: ref }]);
  });

  it("asks nothing before Deliver now of an item that does not wait on its owner", async () => {
    const { root } = render();
    expect(items(root).map(text)).not.toContain("Let Factory start it");
    await act(async () => itemNamed(root, "Deliver now").props.onClick());
    expect(host.asked).toEqual([]);
    expect(host.started).toHaveLength(1);
  });
});

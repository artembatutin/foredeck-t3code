import { RegistryContext } from "@effect/atom-react";
import type { FactoryFleetRow } from "@t3tools/client-runtime/fd/factory";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { ReactElement, ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

// GT is initialized only in the browser; this resolves its hooks to English like `m()` does.
vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  const sourceGT = await (await import("gt-react/testing")).getGT();
  const passthrough = ({ children }: { children?: unknown }) => children ?? null;
  return { ...gt, useGT: () => sourceGT, useMessages: () => gt.mSource, T: passthrough };
});

const host = vi.hoisted(() => ({
  /** The Factory commands the viewer holds the grant for. */
  permitted: new Set<string>(["resume", "stop", "cancel", "rejectPlan"]),
  sent: [] as Array<readonly [string, unknown]>,
  navigated: [] as Array<unknown>,
}));

vi.mock("../../hooks/useSettings", () => ({ useClientSettings: () => "locale" }));
vi.mock("../../components/ui/tooltip", async () => {
  const { cloneElement } = await import("react");
  return {
    Tooltip: ({ children }: { children: ReactNode }) => <>{children}</>,
    TooltipTrigger: ({ render, children }: { render: ReactElement; children?: ReactNode }) =>
      cloneElement(render, {}, children),
    TooltipPopup: () => null,
  };
});
vi.mock("./state", async () => {
  const { Atom } = await import("effect/reactivity");
  const command = (label: string) => ({
    label,
    permissionAtom: () => Atom.make(host.permitted.has(label)).pipe(Atom.keepAlive),
  });
  return {
    factoryEnvironment: {
      resume: command("resume"),
      stop: command("stop"),
      cancel: command("cancel"),
      rejectPlan: command("rejectPlan"),
      runOnModel: command("runOnModel"),
    },
  };
});
vi.mock("../../state/environments", () => ({
  useConnectedEnvironmentIds: () => [environmentId],
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: { readonly label: string }) => (input: unknown) => {
    host.sent.push([command.label, input]);
    return Promise.resolve({ _tag: "Success", value: undefined });
  },
}));
vi.mock("../../state/entities", () => ({ useQuietThreadShell: () => null }));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => (target: unknown) => host.navigated.push(target),
}));
vi.mock("./FactoryMergePullRequest", () => ({
  useFactoryMerge: () => ({ offered: false, merging: false, confirm: () => {}, dialog: null }),
  FactoryMergeButton: () => null,
}));
vi.mock("../list-rows", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../list-rows")>()),
  FdListRow: ({ aside }: { aside?: { move?: ReactNode; menu?: ReactNode } }) => (
    <div>
      {aside?.move}
      {aside?.menu}
    </div>
  ),
}));
vi.mock("../../components/ui/button", () => ({
  Button: (props: object) => <button {...props} />,
}));
vi.mock("../../components/ui/menu", () => {
  const Part = ({ children }: { children: ReactNode }) => <>{children}</>;
  return {
    Menu: ({ children }: { children: ReactNode }) => <div data-menu>{children}</div>,
    MenuPopup: Part,
    MenuTrigger: ({ render, children }: { render: ReactElement; children: ReactNode }) => (
      <div data-menu-trigger>
        {render}
        {children}
      </div>
    ),
    MenuItem: ({
      render,
      children,
      ...props
    }: {
      render?: ReactElement<{ href?: string }>;
      children: ReactNode;
    }) => (
      <button data-menu-item data-href={render?.props.href} {...props}>
        {children}
      </button>
    ),
  };
});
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
    AlertDialogClose: ({ children }: { children: ReactNode }) => <button>{children}</button>,
  };
});

import { CancelDeliveryDialog } from "../list-rows";
import { FactoryFleetListRow } from "./FactoryFleetListRow";

const environmentId = EnvironmentId.make("env-1");
const deliveryId = FactoryDeliveryId.make("delivery-a");
const pullRequestUrl = "https://github.com/acme/app/pull/42";

const blocked = {
  key: "env-1:delivery-a",
  environmentId,
  deliveryId,
  projectId: ProjectId.make("p1"),
  itemRef: {
    sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
    itemId: WorkItemId.make("fd-7k3qa2"),
  },
  title: "Fix the thing",
  itemKey: "FD-12",
  action: "resume",
  deliveryStatus: "blocked",
  presentation: { word: "Blocked", tone: "yours", yours: true },
  stages: [],
  controls: { stop: false, resume: true, cancel: true },
  family: "single",
  readOnly: false,
  waitsOnThreadId: undefined,
  authorThreadId: ThreadId.make("thread-author"),
  pullRequest: { number: 42, url: pullRequestUrl, threadId: ThreadId.make("thread-pr") },
} as unknown as FactoryFleetRow;

const running = {
  ...blocked,
  action: null,
  deliveryStatus: "running",
  presentation: { word: "Author", tone: "working", yours: false },
  stages: [],
  controls: { stop: true, resume: false, cancel: true },
  pullRequest: undefined,
} as unknown as FactoryFleetRow;

let renderer: ReactTestRenderer | undefined;
let opened = 0;

afterEach(async () => {
  await act(() => renderer?.unmount());
  renderer = undefined;
  opened = 0;
  host.permitted = new Set(["resume", "stop", "cancel", "rejectPlan"]);
  host.sent = [];
  host.navigated = [];
});

async function mount(row: FactoryFleetRow) {
  await act(() => {
    renderer = create(
      <RegistryContext.Provider value={AtomRegistry.make()}>
        <FactoryFleetListRow
          row={row}
          onOpen={() => {
            opened += 1;
          }}
        />
      </RegistryContext.Provider>,
    );
  });
}

const textOf = (node: ReactTestInstance): string =>
  node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");
const root = () => {
  if (renderer === undefined) throw new Error("Not mounted.");
  return renderer.root;
};
const menuItems = () => root().findAll((node) => node.props["data-menu-item"] === true);
const menuLabels = () => menuItems().map(textOf);
const menuItem = (label: string) => {
  const item = menuItems().find((node) => textOf(node) === label);
  if (item === undefined) throw new Error(`No menu item ${label}.`);
  return item;
};
const dialog = () =>
  root().findAll((node) => node.type === "div" && node.props.role === "alertdialog")[0];
const click = (node: ReactTestInstance) => act(async () => node.props.onClick());

describe("a Needs you row's menu", () => {
  it("keeps Resume beside it and offers Open pull request and Cancel delivery", async () => {
    await mount(blocked);
    expect(
      root().findAll((node) => node.type === "button" && textOf(node) === "Resume"),
    ).toHaveLength(1);
    expect(menuLabels()).toEqual([
      "Open pull request",
      "Open thread",
      "Open item",
      "Cancel delivery",
    ]);
    expect(menuItem("Open pull request").props["data-href"]).toBe(pullRequestUrl);
    const trigger = root().find((node) => node.props["data-menu-trigger"] === true);
    expect(trigger.findByType("button").props["aria-label"]).toBe("More actions for FD-12");
  });

  it("cancels its delivery once the confirmation is confirmed, and not before", async () => {
    await mount(blocked);
    await click(menuItem("Cancel delivery"));
    expect(host.sent).toEqual([]);
    expect(textOf(dialog()!)).toContain("Cancel the delivery of FD-12?");
    expect(textOf(dialog()!)).toContain("It stops now and the item leaves the queue.");
    const shared = root().findAllByType(CancelDeliveryDialog);
    expect(shared).toHaveLength(1);
    expect(shared[0]!.props).toMatchObject({ open: true, subject: "FD-12", family: "single" });
    const confirm = dialog()!
      .findAllByType("button")
      .find((node) => textOf(node) === "Cancel delivery");
    await click(confirm!);
    expect(host.sent).toEqual([["cancel", { environmentId, input: { deliveryId } }]]);
    expect(dialog()).toBeUndefined();
  });

  it("opens the author thread and the item", async () => {
    await mount(blocked);
    await click(menuItem("Open thread"));
    expect(host.navigated).toEqual([
      { to: "/$environmentId/$threadId", params: { environmentId, threadId: "thread-author" } },
    ]);
    await click(menuItem("Open item"));
    expect(opened).toBe(1);
  });

  it("offers a viewer without the Factory grant only what opens, never Stop or Cancel", async () => {
    host.permitted = new Set();
    await mount(running);
    expect(menuLabels()).toEqual(["Open thread", "Open item"]);
  });

  it("leaves Cancel to the plan's Reject while a plan waits at its gate", async () => {
    await mount({
      ...blocked,
      action: "review_plan",
      deliveryStatus: "waiting",
      controls: { stop: false, resume: false, cancel: true },
    } as FactoryFleetRow);
    expect(menuLabels()).not.toContain("Cancel delivery");
  });
});

describe("a Running row's menu", () => {
  it("offers Stop after this stage, which stops its delivery", async () => {
    await mount(running);
    expect(menuLabels()).toEqual([
      "Stop after this stage",
      "Open thread",
      "Open item",
      "Cancel delivery",
    ]);
    await click(menuItem("Stop after this stage"));
    expect(host.sent).toEqual([["stop", { environmentId, input: { deliveryId } }]]);
  });

  it("leaves out Stop for a viewer who may not stop", async () => {
    host.permitted.delete("stop");
    await mount(running);
    expect(menuLabels()).not.toContain("Stop after this stage");
  });
});

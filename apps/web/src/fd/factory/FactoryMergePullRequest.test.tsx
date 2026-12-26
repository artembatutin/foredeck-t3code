import { RegistryContext } from "@effect/atom-react";
import type { FactoryFleetRow, FactoryRepositoryRow } from "@t3tools/client-runtime/fd/factory";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { ReactElement, ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

// GT is initialized only in the browser; this resolves its hooks to English like `m()` does.
vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  const sourceGT = await (await import("gt-react/testing")).getGT();
  const passthrough = ({ children }: { children?: unknown }) => children ?? null;
  return { ...gt, useGT: () => sourceGT, useMessages: () => gt.mSource, T: passthrough };
});

/** The pull request both rows read, the fleet they list, and the merges and requests they sent. */
const host = vi.hoisted(() => ({
  detail: undefined as unknown,
  fleetRows: [] as Array<unknown>,
  /** Whether the item's source can mark items done; null while unknown. */
  takesDone: null as boolean | null,
  closePermitted: true,
  /** The refusal the ask to mark the item done on merge meets; null when it is accepted. */
  closeRefusal: null as string | null,
  /** Toasts raised through Work's toast helper, which Factory's write results share. */
  toasts: [] as Array<unknown>,
  /** Toasts raised on the app-wide manager directly, past that helper. */
  globalToasts: [] as Array<unknown>,
  ran: [] as Array<{ action: string; method: unknown }>,
  sent: [] as Array<readonly [string, unknown]>,
  /** Settles the merge in flight; merges hang until it is called. */
  settle: [] as Array<() => void>,
  /** The project's saved repository merge order. */
  mergeOrder: [] as Array<string>,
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
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const command = (label: string) => ({
    label,
    // Without the cancel grant the fleet row's menu offers no Cancel; `FactoryFleetRowMenu.test` covers it.
    permissionAtom: () =>
      Atom.make(label === "closeItemOnMerge" ? host.closePermitted : label !== "cancel").pipe(
        Atom.keepAlive,
      ),
  });
  return {
    factoryEnvironment: {
      resume: command("resume"),
      cancel: command("cancel"),
      stop: command("stop"),
      rejectPlan: command("rejectPlan"),
      runOnModel: command("runOnModel"),
      closeItemOnMerge: command("closeItemOnMerge"),
      merge: command("factoryMerge"),
      settings: () =>
        Atom.make(AsyncResult.success({ repositoryMergeOrder: host.mergeOrder })).pipe(
          Atom.keepAlive,
        ),
    },
  };
});
vi.mock("./hooks", () => ({
  useWorkSourceTakesDone: (_environmentId: unknown, _projectId: unknown, sourceId: unknown) =>
    sourceId === null ? null : host.takesDone,
  useFactoryFleet: () => ({ rows: host.fleetRows, environments: [] }),
}));
vi.mock("../../state/environments", () => ({
  useConnectedEnvironmentIds: () => [environmentId],
}));
vi.mock("../../state/use-atom-command", async () => {
  const { Cause } = await import("effect");
  const { FactoryError } = await import("@t3tools/contracts/fd/factory");
  return {
    useAtomCommand: (command: { readonly label: string }) => (input: unknown) => {
      host.sent.push([command.label, input]);
      // The ask is sent before the merge, so the server marks the item done when the merge lands.
      host.ran.push({ action: command.label, method: undefined });
      return Promise.resolve(
        command.label === "closeItemOnMerge" && host.closeRefusal !== null
          ? {
              _tag: "Failure",
              cause: Cause.fail(
                new FactoryError({ reason: "refused", message: host.closeRefusal }),
              ),
            }
          : { _tag: "Success", value: undefined },
      );
    },
  };
});
vi.mock("../../components/ui/toast", () => ({
  toastManager: { add: (toast: unknown) => host.globalToasts.push(toast) },
}));
vi.mock("../work-management", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../work-management")>()),
  useWorkToasts: () => ({ add: (toast: unknown) => host.toasts.push(toast) }),
}));
vi.mock("../../state/pullRequests", async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  return {
    pullRequestEnvironment: {
      detail: () => Atom.make(AsyncResult.success(host.detail)).pipe(Atom.keepAlive),
    },
  };
});
// Each caller gets its own runner, as in the app, so only shared state can tell a second caller.
vi.mock("../../components/pullRequest/usePullRequestActions", () => ({
  usePullRequestActionRunner: () => ({
    pendingAction: null,
    perform: (action: string, method: unknown) => {
      host.ran.push({ action, method });
      return new Promise<void>((resolve) => host.settle.push(resolve));
    },
  }),
  usePullRequestDefaultMergeMethodResolver: () => () => undefined,
}));
vi.mock("../../state/entities", () => ({
  useQuietThreadShell: () => ({
    pullRequests: [{ host: "github.com", repository: "acme/app", number: 42, url }],
  }),
}));
vi.mock("../list-rows", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../list-rows")>()),
  FdListRow: ({
    meta,
    aside,
  }: {
    meta?: ReactNode;
    aside?: { move?: ReactNode; menu?: ReactNode };
  }) => (
    <div>
      {meta}
      {aside?.move}
      {aside?.menu}
    </div>
  ),
}));
// The row here has no item, so it never edits one; loading the editing row first would reach this
// module through Work's index before the Work mock above is in place.
vi.mock("./FactoryItemRow", () => ({ FactoryItemRow: () => null }));
// The row's menu is `FactoryFleetRowMenu.test`'s; here it only has to stay out of the way.
vi.mock("./FactoryFleetRowMenu", () => ({
  useFactoryFleetRowActions: () => ({ items: null, dialogs: null }),
  FactoryRowMenuButton: () => null,
}));
vi.mock("../../components/ui/menu", async () => {
  const { cloneElement } = await import("react");
  return {
    Menu: ({ children }: { children: ReactNode }) => <div data-menu="">{children}</div>,
    MenuTrigger: ({ render, children }: { render: ReactElement; children: ReactNode }) =>
      cloneElement(render, {}, children),
    MenuPopup: ({ children }: { children: ReactNode }) => <div role="menu">{children}</div>,
    MenuItem: ({
      render,
      children,
      disabled,
    }: {
      render?: ReactElement<{ role?: string }>;
      children: ReactNode;
      disabled?: boolean;
    }) =>
      render === undefined ? (
        <div role="menuitem" aria-disabled={disabled}>
          {children}
        </div>
      ) : (
        cloneElement(render, { role: "menuitem" }, children)
      ),
  };
});
vi.mock("../../components/ui/button", () => ({
  Button: (props: object) => <button {...props} />,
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
    AlertDialogClose: ({ children }: { children: ReactNode }) => <button>{children}</button>,
  };
});

import { FactoryFleetListRow } from "./FactoryFleetListRow";
import { FactoryWorkRowSignal } from "./FactoryWorkRowSignal";

const environmentId = EnvironmentId.make("env-1");
const projectId = ProjectId.make("p1");
const url = "https://github.com/acme/app/pull/42";
const itemRef = {
  sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
  itemId: WorkItemId.make("fd-7k3qa2"),
};
const PULL_REQUEST_LINE = "PR #42 · 3 files, +40 −2 · verify passed";

const row = {
  key: "env-1:delivery-a",
  environmentId,
  deliveryId: FactoryDeliveryId.make("delivery-a"),
  projectId,
  itemRef,
  title: "Fix the thing",
  itemKey: "FD-12",
  action: "merge",
  pullRequest: { number: 42, url, threadId: ThreadId.make("thread-1") },
  pullRequestLine: PULL_REQUEST_LINE,
  presentation: { word: "Finished", tone: "finished" },
  stages: [],
  controls: { stop: false, resume: false, cancel: true },
  family: "single",
  readOnly: false,
} as unknown as FactoryFleetRow;

const repository = (
  path: string,
  number: number,
  state: FactoryRepositoryRow["state"] = "open",
  name = path,
): FactoryRepositoryRow => ({
  key: path,
  name,
  path,
  pullRequest: {
    number,
    url: `https://github.com/acme/${name}/pull/${number}`,
    threadId: ThreadId.make("thread-1"),
  },
  state,
  branch: undefined,
});
// In the order a delivery lists them: by path.
const THREE_REPOSITORIES = [
  repository("api", 3),
  repository("libs/shared", 5, "open", "shared"),
  repository("web", 8),
];

const mergeable = {
  provider: "github",
  number: 42,
  url,
  state: "open",
  isDraft: false,
  mergeability: "mergeable",
  headSha: "0123456789abcdef0123456789abcdef01234567",
  checks: [{ name: "ci", status: "success" }],
  capabilities: { actions: ["merge"], mergeMethods: ["squash"] },
  viewerPermissions: { actions: ["merge"] },
  mergeCapabilities: { merge: false, squash: true, rebase: false, "fast-forward": false },
};

let registry: AtomRegistry.AtomRegistry;
let renderer: ReactTestRenderer | undefined;

beforeEach(() => {
  registry = AtomRegistry.make();
  host.detail = mergeable;
  host.fleetRows = [row];
});

afterEach(async () => {
  for (const settle of host.settle) settle();
  await act(() => renderer?.unmount());
  renderer = undefined;
  host.takesDone = null;
  host.closePermitted = true;
  host.closeRefusal = null;
  host.toasts = [];
  host.globalToasts = [];
  host.ran = [];
  host.sent = [];
  host.settle = [];
  host.mergeOrder = [];
});

const fleetRow = () => (
  <FactoryFleetListRow row={host.fleetRows[0] as FactoryFleetRow} onOpen={() => undefined} />
);
const workRow = () => (
  <FactoryWorkRowSignal.Delivery
    environmentId={environmentId}
    item={{ ref: itemRef, key: "FD-12", invalid: null } as never}
    onOpen={() => undefined}
  >
    {(delivery) => (
      <section>
        {delivery?.state}
        {delivery?.move}
        {delivery?.below}
      </section>
    )}
  </FactoryWorkRowSignal.Delivery>
);

async function mount(...surfaces: ReadonlyArray<() => ReactNode>) {
  await act(() => {
    renderer = create(
      <RegistryContext.Provider value={registry}>
        {surfaces.map((surface, index) => (
          <div key={surface.name} data-surface={index}>
            {surface()}
          </div>
        ))}
      </RegistryContext.Provider>,
    );
  });
}

// The width sizer is hidden from assistive tech, so it is not part of a button's name.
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
const surface = (index: number) =>
  root().find((node) => node.type === "div" && node.props["data-surface"] === index);
const dialog = () =>
  root().findAll((node) => node.type === "div" && node.props.role === "alertdialog")[0];
const buttons = (within: ReactTestInstance, label: string) =>
  within.findAll((node) => node.type === "button" && textOf(node) === label);
const press = (button: ReactTestInstance | undefined) => {
  if (button === undefined) throw new Error("No such button.");
  return act(async () => button.props.onClick());
};

describe.each([
  ["a Factory view row", fleetRow],
  ["a Work row", workRow],
])("Merge from %s", (_name, surfaceOf) => {
  it("confirms with Cancel and Merge, which asks the item done on merge, then merges", async () => {
    host.takesDone = true;
    await mount(surfaceOf);
    await press(buttons(root(), "Merge")[0]);
    expect(textOf(dialog()!)).toContain(
      "Merges #42 using squash and marks FD-12 done when the merge lands.",
    );
    expect(dialog()!.findAllByType("button").map(textOf)).toEqual(["Cancel", "Merge"]);
    await press(buttons(dialog()!, "Merge")[0]);
    expect(host.sent).toEqual([
      ["closeItemOnMerge", { environmentId, input: { deliveryId: "delivery-a" } }],
    ]);
    expect(host.ran).toEqual([
      { action: "closeItemOnMerge", method: undefined },
      { action: "merge", method: "squash" },
    ]);
    expect(host.toasts).toEqual([]);
  });

  it("still merges when the item cannot be asked done, and shows why", async () => {
    host.takesDone = true;
    host.closeRefusal = "Refused here.";
    await mount(surfaceOf);
    await press(buttons(root(), "Merge")[0]);
    await press(buttons(dialog()!, "Merge")[0]);
    expect(host.ran.at(-1)).toEqual({ action: "merge", method: "squash" });
    expect(dialog()).toBeUndefined();
    expect(host.toasts).toEqual([
      {
        type: "error",
        title: "FD-12 will not be marked done on merge",
        description: "Refused here.",
      },
    ]);
    expect(host.globalToasts).toEqual([]);
  });

  it.each([
    ["its source takes no done", false, true],
    ["its source is not known", null, true],
    ["the connection may not ask for it", true, false],
  ] as const)("only merges when %s", async (_case, takesDone, permitted) => {
    host.takesDone = takesDone;
    host.closePermitted = permitted;
    await mount(surfaceOf);
    await press(buttons(root(), "Merge")[0]);
    expect(textOf(dialog()!)).toContain("This merges #42 using squash.");
    expect(dialog()!.findAllByType("button").map(textOf)).toEqual(["Cancel", "Merge"]);
    await press(buttons(dialog()!, "Merge")[0]);
    expect(host.sent).toEqual([]);
    expect(host.ran).toEqual([{ action: "merge", method: "squash" }]);
  });

  it("has Factory merge every pull request of a delivery across several repositories", async () => {
    host.takesDone = true;
    host.fleetRows = [{ ...row, severalRepositories: true, repositories: THREE_REPOSITORIES }];
    await mount(surfaceOf);
    await press(buttons(root(), "Merge")[0]);
    expect(textOf(dialog()!)).toContain("Merge every pull request of this delivery?");
    // By path while the project names no order.
    expect(textOf(dialog()!)).toContain(
      "Factory merges api #3, then shared #5, then web #8, in that order and none unless all can, and marks FD-12 done when they land. If one fails to merge, Factory stops there and the rest stay open.",
    );
    await press(buttons(dialog()!, "Merge")[0]);
    // Never the host's merge of the one pull request shown, which could leave the others open.
    expect(host.ran).toEqual([
      { action: "closeItemOnMerge", method: undefined },
      { action: "factoryMerge", method: undefined },
    ]);
    expect(host.sent).toEqual([
      ["closeItemOnMerge", { environmentId, input: { deliveryId: "delivery-a" } }],
      ["factoryMerge", { environmentId, input: { deliveryId: "delivery-a" } }],
    ]);
    expect(host.toasts).toEqual([]);
  });
});

describe.each([
  ["a Factory view row", fleetRow],
  ["a Work row", workRow],
])("Merge of several repositories from %s", (_name, surfaceOf) => {
  it("names the open pull requests in the project's merge order", async () => {
    host.mergeOrder = ["web", "libs/shared"];
    host.fleetRows = [
      {
        ...row,
        severalRepositories: true,
        repositories: [...THREE_REPOSITORIES, repository("docs", 2, "merged")],
      },
    ];
    await mount(surfaceOf);
    await press(buttons(root(), "Merge")[0]);
    expect(textOf(dialog()!)).toContain(
      "Factory merges web #8, then shared #5, then api #3, in that order and none unless all can. If one fails to merge, Factory stops there and the rest stay open.",
    );
    // The one merged already is not merged again.
    expect(textOf(dialog()!)).not.toContain("docs");
  });
});

describe("a Factory view row of a delivery across several repositories", () => {
  it("keeps one line and opens its pull requests from one menu, in the project's merge order", async () => {
    host.mergeOrder = ["web"];
    host.fleetRows = [
      {
        ...row,
        action: "none",
        pullRequestLine: undefined,
        severalRepositories: true,
        repositories: [...THREE_REPOSITORIES, repository("docs", 2, "merged")],
      },
    ];
    await mount(fleetRow);
    const trigger = root().find(
      (node) =>
        node.type === "button" && node.props["aria-label"] === "Pull requests of this delivery",
    );
    expect(textOf(trigger)).toBe("4 PRs");
    // No single pull request's number stands for the delivery.
    expect(root().findAll((node) => node.type === "a" && textOf(node) === "#42")).toEqual([]);
    const items = root().findAll((node) => node.props.role === "menuitem" && node.type === "a");
    expect(items.map((item) => [textOf(item), item.props.href])).toEqual([
      ["web #8 · open", "https://github.com/acme/web/pull/8"],
      ["api #3 · open", "https://github.com/acme/api/pull/3"],
      ["docs #2 · merged", "https://github.com/acme/docs/pull/2"],
      ["shared #5 · open", "https://github.com/acme/shared/pull/5"],
    ]);
  });

  it("links its one pull request's number when it has one repository", async () => {
    host.fleetRows = [{ ...row, action: "none", pullRequestLine: undefined }];
    await mount(fleetRow);
    expect(root().findAll((node) => node.props["data-menu"] === "")).toEqual([]);
    const [link] = root().findAll((node) => node.type === "a" && textOf(node) === "#42");
    expect(link?.props.href).toBe(url);
  });
});

describe("a pending merge", () => {
  it("reads Merging… on every surface showing the delivery, not only where it was pressed", async () => {
    await mount(fleetRow, workRow);
    expect(buttons(surface(1), "Merge")).toHaveLength(1);
    await press(buttons(surface(0), "Merge")[0]);
    await press(buttons(dialog()!, "Merge")[0]);
    for (const index of [0, 1]) {
      const [merging] = buttons(surface(index), "Merging…");
      expect(merging?.props.disabled).toBe(true);
    }
    await act(async () => {
      for (const settle of host.settle) settle();
    });
    expect(buttons(surface(0), "Merge")).toHaveLength(1);
    expect(buttons(surface(1), "Merge")).toHaveLength(1);
  });
});

describe("a Work row waiting on its owner's merge", () => {
  it("says the same state and offers the same button as the Factory view's row", async () => {
    await mount(fleetRow, workRow);
    const said = [0, 1].map((index) => ({
      phrase: textOf(surface(index).find((node) => node.props["data-row-state-phrase"] === "")),
      merge: buttons(surface(index), "Merge").map((button) => button.props["aria-label"]),
    }));
    expect(said[0]).toEqual({
      phrase: "Ready to merge",
      merge: ["Merge the pull request of FD-12"],
    });
    expect(said[1]).toEqual(said[0]);
  });
});

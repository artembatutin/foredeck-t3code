import { RegistryContext } from "@effect/atom-react";
import type { FactoryFleetRow } from "@t3tools/client-runtime/fd/factory";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { AtomRegistry } from "effect/reactivity";
import type { ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

// GT is initialized only in the browser; this resolves its hooks to English like `m()` does.
vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  const sourceGT = await (await import("gt-react/testing")).getGT();
  const passthrough = ({ children }: { children?: unknown }) => children ?? null;
  return { ...gt, useGT: () => sourceGT, useMessages: () => gt.mFallback, T: passthrough };
});

/** The pull request both rows read, the fleet they list, and the merges and requests they sent. */
const host = vi.hoisted(() => ({
  detail: undefined as unknown,
  fleetRows: [] as Array<unknown>,
  /** Whether the item's source marks items done as a second step; null while unknown. */
  marksDone: null as boolean | null,
  closePermitted: true,
  ran: [] as Array<{ action: string; method: unknown }>,
  sent: [] as Array<readonly [string, unknown]>,
  /** Settles the merge in flight; merges hang until it is called. */
  settle: [] as Array<() => void>,
}));

vi.mock("./state", async () => {
  const { Atom } = await import("effect/reactivity");
  const command = (label: string) => ({
    label,
    permissionAtom: () =>
      Atom.make(label === "closeItemOnMerge" ? host.closePermitted : true).pipe(Atom.keepAlive),
  });
  return {
    factoryEnvironment: {
      resume: command("resume"),
      closeItemOnMerge: command("closeItemOnMerge"),
    },
  };
});
vi.mock("./hooks", () => ({
  useWorkSourceMarksDoneOnMerge: (
    _environmentId: unknown,
    _projectId: unknown,
    sourceId: unknown,
  ) => (sourceId === null ? null : host.marksDone),
  useFactoryFleet: () => ({ rows: host.fleetRows, environments: [] }),
}));
vi.mock("../../state/environments", () => ({
  useConnectedEnvironmentIds: () => [environmentId],
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: { readonly label: string }) => (input: unknown) => {
    host.sent.push([command.label, input]);
    return Promise.resolve({ _tag: "Success", value: undefined });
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
vi.mock("../list-rows", () => ({
  FdListRow: ({ actions }: { actions?: ReactNode }) => <div>{actions}</div>,
}));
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
    AlertDialogClose: Part,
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
} as unknown as FactoryFleetRow;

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
/** What the Work row's slot handed its row. */
let handed: { hint: unknown; pullRequestLine: unknown } | undefined;

beforeEach(() => {
  registry = AtomRegistry.make();
  host.detail = mergeable;
  host.fleetRows = [row];
});

afterEach(async () => {
  for (const settle of host.settle) settle();
  await act(() => renderer?.unmount());
  renderer = undefined;
  handed = undefined;
  host.marksDone = null;
  host.closePermitted = true;
  host.ran = [];
  host.sent = [];
  host.settle = [];
});

const fleetRow = () => (
  <FactoryFleetListRow row={row} glyph={null} title={row.title} onOpen={() => undefined} />
);
const workRow = () => (
  <FactoryWorkRowSignal.Action
    environmentId={environmentId}
    projectId={projectId}
    item={{ ref: itemRef, key: "FD-12", invalid: null } as never}
  >
    {(hint, merge, pullRequestLine) => {
      handed = { hint, pullRequestLine };
      return <section>{merge}</section>;
    }}
  </FactoryWorkRowSignal.Action>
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
  it("offers Merge and mark done where the card would", async () => {
    host.marksDone = true;
    await mount(surfaceOf);
    await press(buttons(root(), "Merge")[0]);
    expect(textOf(dialog()!)).toContain(
      "Merges #42 using squash and marks FD-12 done when the merge lands.",
    );
    expect(buttons(dialog()!, "Merge only")).toHaveLength(1);
    await press(buttons(dialog()!, "Merge and mark done")[0]);
    expect(host.sent).toEqual([
      ["closeItemOnMerge", { environmentId, input: { deliveryId: "delivery-a" } }],
    ]);
    expect(host.ran).toEqual([{ action: "merge", method: "squash" }]);
  });

  it.each([
    ["its source closes items on merge or takes no done", false, true],
    ["its source is not known", null, true],
    ["the connection may not ask for it", true, false],
  ] as const)("offers the one Merge when %s", async (_case, marksDone, permitted) => {
    host.marksDone = marksDone;
    host.closePermitted = permitted;
    await mount(surfaceOf);
    await press(buttons(root(), "Merge")[0]);
    expect(textOf(dialog()!)).toContain("This merges #42 using squash.");
    expect(buttons(dialog()!, "Merge and mark done")).toEqual([]);
    await press(buttons(dialog()!, "Merge")[0]);
    expect(host.sent).toEqual([]);
    expect(host.ran).toEqual([{ action: "merge", method: "squash" }]);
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
  it("is handed the pull request's one line for its meta", async () => {
    await mount(workRow);
    expect(handed).toEqual({ hint: "merge", pullRequestLine: PULL_REQUEST_LINE });
  });
});

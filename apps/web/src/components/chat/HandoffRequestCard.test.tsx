import type { HandoffRequestItem } from "@t3tools/client-runtime/handoff-request";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { createElement, type ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const host = vi.hoisted(() => ({
  targets: {} as { data?: unknown; error?: string | null; isPending?: boolean },
  refresh: vi.fn(),
  linkable: [] as Array<{
    environmentId: string;
    label: string;
    linked: boolean;
    connected: boolean;
    urls: string[];
  }>,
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
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => true }));
vi.mock("~/state/query", () => ({
  useEnvironmentQuery: () => ({
    data: null,
    error: null,
    isPending: false,
    refresh: host.refresh,
    ...host.targets,
  }),
}));
vi.mock("~/state/peerPairingCode", () => ({ mintPairingCodeOn: vi.fn() }));
vi.mock("~/state/peerLinks", () => ({
  peerLinkEnvironment: { link: { permissionAtom: () => "mayLinkHere" } },
  useLinkableMachines: () => host.linkable,
}));
vi.mock("~/state/session", () => ({
  useEnvironmentsWithScope: (machines: ReadonlyArray<{ environmentId: string }>) =>
    new Set(machines.map((machine) => machine.environmentId)),
}));
vi.mock("~/state/threadHandoff", () => ({
  canMoveThreadsAtom: () => "canMove",
  threadHandoffEnvironment: { options: () => "options", start: "start", cancel: "cancel" },
}));
vi.mock("~/state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("./useHandoffProject", () => ({
  useHandoffProject: () => ({ picker: null, projectId: undefined, clone: undefined }),
}));
vi.mock("./WorkLog", () => ({ WorkLogRow: () => null }));
vi.mock("../settings/LinkAccessPicker", () => ({ LinkAccessPicker: () => null }));
vi.mock("../ui/button", () => ({
  Button: (props: object) => createElement("button", props),
}));
vi.mock("../ui/select", () => {
  const passthrough = ({ children }: { children?: ReactNode }) =>
    createElement("div", null, children);
  return {
    Select: (props: { disabled?: boolean; children?: ReactNode }) =>
      createElement(
        "div",
        { "data-select": true, "data-disabled": props.disabled },
        props.children,
      ),
    SelectItem: passthrough,
    SelectPopup: passthrough,
    SelectTrigger: passthrough,
    SelectValue: passthrough,
  };
});

const { HandoffRequestCard } = await import("./HandoffRequestCard");

let view: ReactTestRenderer | undefined;
afterEach(() => {
  act(() => view?.unmount());
  view = undefined;
  host.targets = {};
  host.linkable = [];
  vi.clearAllMocks();
});

const NO_MACHINES = "This machine has no linked machines.";

function renderCard() {
  const item = {
    id: "item-a",
    type: "handoff_request",
    threadId: ThreadId.make("t-a"),
    handoffStatus: "pending",
  } as unknown as HandoffRequestItem;
  act(() => {
    view = create(
      <HandoffRequestCard
        environmentId={EnvironmentId.make("env-a")}
        item={item}
        visibility="local"
      />,
    );
  });
  return view!;
}

const text = (node: ReactTestInstance): string =>
  node.children.map((child) => (typeof child === "string" ? child : text(child))).join("");
const alerts = (rendered: ReactTestRenderer) =>
  rendered.root.findAll((node) => node.type === "p" && node.props.role === "alert");
const buttons = (rendered: ReactTestRenderer, words: string) =>
  rendered.root.findAll((node) => node.type === "button" && text(node) === words);
const lines = (rendered: ReactTestRenderer, words: string) =>
  rendered.root.findAll((node) => node.type === "p" && text(node) === words);
const select = (rendered: ReactTestRenderer) =>
  rendered.root.find((node) => node.type === "div" && node.props["data-select"] === true);

describe("An agent's ask to move its thread", () => {
  it("says the machine has no linked machines when none is linked or linkable", () => {
    host.targets = { data: { options: [] } };
    const rendered = renderCard();

    const found = lines(rendered, NO_MACHINES);
    expect(found).toHaveLength(1);
    expect(found[0]!.props.className).toContain("text-muted-foreground");
    expect(select(rendered).props["data-disabled"]).toBe(true);
    expect(buttons(rendered, "Move")[0]!.props.disabled).toBe(true);
    expect(buttons(rendered, "Not now")[0]!.props.disabled).toBe(false);
    expect(buttons(rendered, "Retry")).toHaveLength(0);
    expect(alerts(rendered)).toHaveLength(0);
  });

  it("shows a failed read as an alert, and Retry asks the linked machines again", () => {
    host.targets = { error: "The server is unreachable." };
    const rendered = renderCard();

    expect(alerts(rendered).map(text)).toEqual(["The server is unreachable."]);
    expect(lines(rendered, NO_MACHINES)).toHaveLength(0);
    const retry = buttons(rendered, "Retry");
    expect(retry).toHaveLength(1);
    expect(retry[0]!.props.disabled).toBe(false);
    act(() => retry[0]!.props.onClick());
    expect(host.refresh).toHaveBeenCalledTimes(1);
  });

  it("disables Retry while the linked machines are asked again", () => {
    host.targets = { error: "The server is unreachable.", isPending: true };
    const rendered = renderCard();

    expect(buttons(rendered, "Retry")[0]!.props.disabled).toBe(true);
  });

  it("with a machine to offer, shows neither the no-machines line nor Retry", () => {
    host.targets = {
      data: { options: [{ environmentId: "env-b", label: "Studio", reason: null }] },
    };
    const offered = renderCard();
    expect(lines(offered, NO_MACHINES)).toHaveLength(0);
    expect(buttons(offered, "Retry")).toHaveLength(0);
    expect(select(offered).props["data-disabled"]).toBe(false);
    act(() => view?.unmount());

    host.targets = { data: { options: [] } };
    host.linkable = [
      { environmentId: "env-c", label: "Laptop", linked: false, connected: true, urls: ["x"] },
    ];
    const linkable = renderCard();
    expect(lines(linkable, NO_MACHINES)).toHaveLength(0);
    expect(buttons(linkable, "Retry")).toHaveLength(0);
  });
});

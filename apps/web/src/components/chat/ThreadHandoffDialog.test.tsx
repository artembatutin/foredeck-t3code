import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { createElement, type ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const host = vi.hoisted(() => ({
  targets: {} as { data?: unknown; error?: string | null; isPending?: boolean },
  refresh: vi.fn(),
  closed: vi.fn(),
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
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children?: ReactNode }) => createElement("a", null, children),
}));
vi.mock("~/rpc/atomRegistry", () => ({ appAtomRegistry: { set: vi.fn() } }));
vi.mock("~/state/environments", () => ({ useEnvironmentMachines: () => new Map() }));
vi.mock("~/state/query", () => ({
  useEnvironmentQuery: () => ({
    data: null,
    error: null,
    isPending: false,
    refresh: host.refresh,
    ...host.targets,
  }),
}));
vi.mock("~/state/threadHandoff", () => ({
  threadHandoffDialogThreadAtom: "threadHandoffDialogThreadAtom",
  threadHandoffEnvironment: { options: () => "options", start: "start" },
}));
vi.mock("~/state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("./useHandoffProject", () => ({
  useHandoffProject: () => ({ picker: null, projectId: undefined, clone: undefined }),
}));
vi.mock("../EnvironmentMachineIcon", () => ({ EnvironmentMachineIcon: () => null }));
vi.mock("../ui/button", () => ({
  Button: (props: object) => createElement("button", props),
}));
vi.mock("../ui/spinner", () => ({ Spinner: () => null }));
vi.mock("../ui/radio-group", () => ({
  Radio: () => null,
  RadioGroup: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
}));
vi.mock("../ui/toast", () => ({ stackedThreadToast: vi.fn(), toastManager: { add: vi.fn() } }));
vi.mock("../ui/dialog", () => {
  const passthrough = ({ children }: { children?: ReactNode }) =>
    createElement("div", null, children);
  return {
    Dialog: passthrough,
    DialogDescription: passthrough,
    DialogFooter: passthrough,
    DialogHeader: passthrough,
    DialogPanel: passthrough,
    DialogPopup: passthrough,
    DialogTitle: passthrough,
  };
});

const { ThreadHandoffDialog } = await import("./ThreadHandoffDialog");

let view: ReactTestRenderer | undefined;
// The dialog compares the window it is in with the page's own.
beforeEach(() => {
  vi.stubGlobal("window", {});
});

afterEach(() => {
  act(() => view?.unmount());
  view = undefined;
  host.targets = {};
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function renderDialog() {
  act(() => {
    view = create(
      <ThreadHandoffDialog
        threadRef={{ environmentId: EnvironmentId.make("env-a"), threadId: ThreadId.make("t-a") }}
        onClose={host.closed}
      />,
    );
  });
  return view!;
}

const text = (node: ReactTestInstance): string =>
  node.children.map((child) => (typeof child === "string" ? child : text(child))).join("");
const alerts = (rendered: ReactTestRenderer) =>
  rendered.root.findAll((node) => node.type === "p" && node.props.role === "alert");
const retry = (rendered: ReactTestRenderer) =>
  rendered.root.findAll((node) => node.type === "button" && text(node) === "Retry");
const shows = (rendered: ReactTestRenderer, words: string) =>
  rendered.root.findAll((node) => node.type === "p" && text(node).includes(words)).length > 0;

describe("Continue on another machine", () => {
  it("shows a failed read of the linked machines as an alert, and Retry asks them again", () => {
    host.targets = { error: "The server is unreachable." };
    const rendered = renderDialog();

    const [alert] = alerts(rendered);
    expect(alerts(rendered).map(text)).toEqual(["The server is unreachable."]);
    expect(alert!.props.className).toContain("text-destructive");

    const buttons = retry(rendered);
    expect(buttons).toHaveLength(1);
    expect(buttons[0]!.props.disabled).toBe(false);
    act(() => buttons[0]!.props.onClick());
    expect(host.refresh).toHaveBeenCalledTimes(1);
  });

  it("disables Retry while the linked machines are asked again", () => {
    host.targets = { error: "The server is unreachable.", isPending: true };
    const rendered = renderDialog();

    const buttons = retry(rendered);
    expect(buttons).toHaveLength(1);
    expect(buttons[0]!.props.disabled).toBe(true);
  });

  it("offers no Retry while asking or when the read list has no machines", () => {
    host.targets = { isPending: true };
    const asking = renderDialog();
    expect(shows(asking, "Asking linked machines…")).toBe(true);
    expect(retry(asking)).toHaveLength(0);
    expect(alerts(asking)).toHaveLength(0);
    act(() => view?.unmount());

    host.targets = { data: { options: [] } };
    const empty = renderDialog();
    expect(shows(empty, "This machine has no linked machines.")).toBe(true);
    expect(retry(empty)).toHaveLength(0);
    expect(alerts(empty)).toHaveLength(0);
  });
});

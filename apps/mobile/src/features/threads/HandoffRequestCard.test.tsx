/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { EnvironmentId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { type OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { useEnvironmentQuery } from "../../state/query";
import { HandoffRequestCard } from "./HandoffRequestCard";

vi.mock("@effect/atom-react", () => ({ useAtomValue: () => true }));
vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({
    children,
    accessibilityRole,
  }: {
    children: ReactNode;
    accessibilityRole?: string;
  }) => <span role={accessibilityRole}>{children}</span>,
}));
vi.mock("../../components/ui/Button", () => ({
  Button: (props: { label: string; disabled?: boolean; onPress: () => void }) => (
    <button type="button" disabled={props.disabled} onClick={props.onPress}>
      {props.label}
    </button>
  ),
}));
vi.mock("../../components/ui/ListChoiceRow", () => ({
  ListChoiceRow: (props: { label: string }) => <div>{props.label}</div>,
}));
vi.mock("../settings/components/SettingsSection", () => ({
  SettingsSection: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("./LinkRequestCard", () => ({ LINK_ACCESS_CHOICES: [] }));
vi.mock("../../state/peerLinks", () => ({
  peerLinkEnvironment: { link: { permissionAtom: () => null } },
  useLinkableMachines: () => [],
}));
vi.mock("../../state/peerPairingCode", () => ({ mintPairingCodeOn: async () => null }));
vi.mock("../../state/query", () => ({ useEnvironmentQuery: vi.fn() }));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => true }));
vi.mock("../../state/threadHandoff", () => ({
  threadHandoffEnvironment: { options: () => null, start: {}, cancel: {} },
  useCanMoveThreads: () => true,
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => async () => ({}) }));
vi.mock("../../state/use-thread-outbox", () => ({
  useQueuedThreadKeys: () => new Set(),
  threadHasQueuedMessages: () => false,
}));
vi.mock("./useHandoffProject", () => ({ useHandoffProject: () => ({ picker: null }) }));

const WAITING = "Asking linked machines…";
const ERROR = "Could not reach the linked machine.";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

function renderWithList(view: {
  data?: unknown;
  error: string | null;
  isPending: boolean;
  refresh?: () => void;
}) {
  vi.mocked(useEnvironmentQuery).mockReturnValue({
    data: null,
    successResult: null,
    failure: null,
    isSuccess: false,
    refresh: () => {},
    ...view,
  } as unknown as ReturnType<typeof useEnvironmentQuery>);
  const projectedItem = {
    visibility: "local",
    item: {
      type: "handoff_request",
      id: TurnItemId.make("item"),
      threadId: ThreadId.make("thread"),
      handoffStatus: "pending",
    },
  } as unknown as OrchestrationV2ProjectedTurnItem;
  act(() =>
    root.render(
      <HandoffRequestCard
        environmentId={EnvironmentId.make("here")}
        projectedItem={projectedItem}
        iconColor="black"
      />,
    ),
  );
}

const tryAgain = () =>
  [...container.querySelectorAll("button")].find((button) => button.textContent === "Try again");

it("shows a failed read as an alert with Try again, not in the muted line", () => {
  renderWithList({ error: ERROR, isPending: false });

  const alerts = container.querySelectorAll('[role="alert"]');
  expect(alerts).toHaveLength(1);
  expect(alerts[0]?.textContent).toBe(ERROR);
  expect(tryAgain()?.disabled).toBe(false);
  expect(container.textContent).not.toContain(WAITING);
});

it("reads the machines again when Try again is pressed", () => {
  const refresh = vi.fn();
  renderWithList({ error: ERROR, isPending: false, refresh });

  act(() => tryAgain()!.click());

  expect(refresh).toHaveBeenCalledTimes(1);
});

it("disables Try again while the machines are asked again", () => {
  renderWithList({ error: ERROR, isPending: true });

  expect(tryAgain()?.disabled).toBe(true);
});

it("shows the waiting line and no Try again while asking", () => {
  renderWithList({ error: null, isPending: true });

  expect(container.textContent).toContain(WAITING);
  expect(tryAgain()).toBeUndefined();
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it("shows a read list as before, with no alert or Try again", () => {
  renderWithList({ data: { options: [] }, error: null, isPending: false });

  expect(container.textContent).toContain("This machine has no linked machines.");
  expect(tryAgain()).toBeUndefined();
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

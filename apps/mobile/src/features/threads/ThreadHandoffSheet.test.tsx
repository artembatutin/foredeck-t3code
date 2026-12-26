/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { useEnvironmentQuery } from "../../state/query";
import { ThreadHandoffSheet } from "./ThreadHandoffSheet";

vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ goBack() {}, isFocused: () => true }),
}));
vi.mock("react-native", () => {
  const Container = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    Platform: { OS: "android" },
    Pressable: ({ children, onPress }: { children: ReactNode; onPress?: () => void }) => (
      <div data-pressable onClick={onPress}>
        {children}
      </div>
    ),
    ScrollView: Container,
    View: Container,
  };
});
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("expo-haptics", () => ({ selectionAsync: async () => {} }));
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
vi.mock("../../components/ui/AppBar", () => ({ AppBar: () => null }));
vi.mock("../../components/ui/SheetHeader", () => ({ SheetHeader: () => null }));
vi.mock("../../components/ui/ScreenContent", () => ({
  ScreenContent: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../native/StackHeader", () => ({ NativeStackScreenOptions: () => null }));
vi.mock("../../state/query", () => ({ useEnvironmentQuery: vi.fn() }));
vi.mock("../../state/threadHandoff", () => ({
  threadHandoffEnvironment: { options: () => null, start: {} },
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => async () => ({}) }));
vi.mock("../../state/use-thread-outbox", () => ({ useQueuedThreadKeys: () => new Set() }));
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
  const route = {
    params: { environmentId: EnvironmentId.make("here"), threadId: ThreadId.make("thread") },
  } as Parameters<typeof ThreadHandoffSheet>[0]["route"];
  act(() => root.render(<ThreadHandoffSheet route={route} />));
}

const tryAgain = () =>
  [...container.querySelectorAll("button")].find((button) => button.textContent === "Try again");

it("shows why a failed read could not ask, as an alert with Try again", () => {
  renderWithList({ error: ERROR, isPending: false });

  expect(container.querySelector('[role="alert"]')?.textContent).toBe(ERROR);
  expect(tryAgain()?.disabled).toBe(false);
  expect(container.textContent).not.toContain(WAITING);
});

it("reads the list again when Try again is pressed", () => {
  const refresh = vi.fn();
  renderWithList({ error: ERROR, isPending: false, refresh });

  act(() => tryAgain()!.click());

  expect(refresh).toHaveBeenCalledTimes(1);
});

it("disables Try again while a read runs after a failure", () => {
  renderWithList({ error: ERROR, isPending: true });

  expect(tryAgain()?.disabled).toBe(true);
});

it("shows the waiting line and no Try again while the first read runs", () => {
  renderWithList({ error: null, isPending: true });

  expect(container.textContent).toContain(WAITING);
  expect(tryAgain()).toBeUndefined();
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it("shows a loaded list without machines as before, with no alert or Try again", () => {
  renderWithList({ data: { options: [] }, error: null, isPending: false });

  expect(container.textContent).toContain("This machine has no linked machines.");
  expect(container.textContent).not.toContain(WAITING);
  expect(tryAgain()).toBeUndefined();
});

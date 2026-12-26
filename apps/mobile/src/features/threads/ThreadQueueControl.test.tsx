/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as Exit from "effect/Exit";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import * as Dialog from "../../components/ui/Dialog";
import { ThreadQueueSheet } from "./ThreadQueueControl";

const commands = vi.hoisted(() => ({
  cancel: vi.fn(),
  steer: vi.fn(),
}));

const WORKFLOW = {
  queuedRuns: [
    {
      run: { id: "run-1", modelSelection: null },
      messageId: "message-1",
      text: "Queued hello",
      attachments: [],
      context: undefined,
      message: null,
      stopBlocksPromotion: false,
    },
  ],
  canSendNow: true,
  canPromoteToSteer: false,
  activeRun: null,
  isHeld: false,
};

vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: string) => (atom === "workflow" ? WORKFLOW : null),
}));
vi.mock("../../state/threads", () => ({
  environmentThreadDetails: {
    queueWorkflowAtom: () => "workflow",
    pendingRequestsAtom: () => "pending",
  },
  threadEnvironment: {
    cancelQueuedRun: "cancel",
    resumeThreadQueue: "resume",
    promoteQueuedRun: "promote",
  },
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: string) =>
    command === "cancel" ? commands.cancel : command === "resume" ? commands.steer : vi.fn(),
}));
vi.mock("../../components/ui/Dialog", () => ({ alert: vi.fn() }));
vi.mock("../../state/entities", () => ({ useQuietThreadShell: () => null }));
vi.mock("./useThreadWorkspace", () => ({ useMissingWorkspace: () => null }));
vi.mock("../../state/queued-run-edit", () => ({
  beginQueuedRunEdit: () => {},
  useQueuedRunEdit: () => null,
  useQueuedRunEditSaving: () => false,
}));
vi.mock("../../state/query", () => ({ useEnvironmentQuery: () => ({ data: null }) }));
vi.mock("../../state/server", () => ({ serverEnvironment: {} }));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => true }));
vi.mock("../../state/assets", () => ({ useAssetUrl: () => null }));
vi.mock("../../state/atom-registry", () => ({ appAtomRegistry: { get: () => null } }));
vi.mock("../../lib/useUniwindTheme", () => ({ useUniwindTheme: () => ({}) }));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({ goBack() {} }) }));
vi.mock("react-native", () => {
  const Container = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    Platform: { OS: "android" },
    Pressable: (props: {
      children: ReactNode;
      accessibilityLabel?: string;
      disabled?: boolean;
      onPress?: () => void;
    }) => (
      <button
        type="button"
        aria-label={props.accessibilityLabel}
        disabled={props.disabled}
        onClick={props.onPress}
      >
        {props.children}
      </button>
    ),
    ScrollView: Container,
    View: Container,
  };
});
vi.mock("react-native-gesture-handler", () => ({
  GestureHandlerRootView: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("react-native-gesture-handler/ReanimatedSwipeable", () => ({
  default: (props: { children: ReactNode; renderRightActions: () => ReactNode }) => (
    <div>
      {props.children}
      {props.renderRightActions()}
    </div>
  ),
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("expo-haptics", () => ({ selectionAsync: async () => {} }));
vi.mock("expo-image", () => ({ Image: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/Button", () => ({ Button: () => null }));
vi.mock("../../components/ui/Menu", () => ({
  Menu: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/FilePreviewModal", () => ({ FilePreviewModal: () => null }));
vi.mock("../../components/ui/SheetHeader", () => ({ SheetHeader: () => null }));
vi.mock("../../components/ui/ScreenContent", () => ({
  ScreenContent: ({ children }: { children: ReactNode }) => children,
}));

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(Dialog.alert).mockClear();
  commands.cancel.mockReset();
  commands.steer.mockReset();
  container = document.createElement("div");
  root = createRoot(container);
  const route = {
    params: { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") },
  } as Parameters<typeof ThreadQueueSheet>[0]["route"];
  act(() => root.render(<ThreadQueueSheet route={route} />));
});

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

const button = (label: string) =>
  [...container.querySelectorAll("button")].find(
    (element) => element.getAttribute("aria-label") === label,
  )!;

async function press(label: string) {
  await act(async () => button(label).click());
}

it("alerts why a Remove failed", async () => {
  commands.cancel.mockResolvedValue(
    AsyncResult.fromExit(Exit.fail({ message: "The queue changed on the server." })),
  );

  await press("Remove queued message");

  expect(commands.cancel).toHaveBeenCalledWith({
    environmentId: "env",
    input: { runId: RunId.make("run-1"), threadId: "thread" },
  });
  expect(Dialog.alert).toHaveBeenCalledWith(
    "Could not remove queued message",
    "The queue changed on the server.",
  );
});

it("asks to try again when a failed Remove has no reason", async () => {
  commands.cancel.mockResolvedValue(AsyncResult.fromExit(Exit.fail({})));

  await press("Remove queued message");

  expect(Dialog.alert).toHaveBeenCalledWith("Could not remove queued message", "Try again.");
});

it("says nothing when a Remove was interrupted", async () => {
  commands.cancel.mockResolvedValue(AsyncResult.fromExit(Exit.failCause(Cause.interrupt())));

  await press("Remove queued message");

  expect(commands.cancel).toHaveBeenCalledTimes(1);
  expect(Dialog.alert).not.toHaveBeenCalled();
});

it("says nothing when a Remove succeeds", async () => {
  commands.cancel.mockResolvedValue(AsyncResult.fromExit(Exit.succeed(undefined)));

  await press("Remove queued message");

  expect(Dialog.alert).not.toHaveBeenCalled();
});

it("still alerts a failed send with the send title", async () => {
  commands.steer.mockResolvedValue(AsyncResult.fromExit(Exit.fail({ message: "The turn ended." })));

  await press("Send now, queued message 1");

  expect(Dialog.alert).toHaveBeenCalledWith("Could not send queued message", "The turn ended.");
});

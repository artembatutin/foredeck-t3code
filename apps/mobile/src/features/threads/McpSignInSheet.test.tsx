/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { EnvironmentId, ProviderThreadId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { McpSignInSheet } from "./McpSignInSheet";

type StartResult =
  | { readonly _tag: "Success"; readonly value: { readonly authorizationUrl: string | null } }
  | { readonly _tag: "Failure"; readonly cause: unknown };

const commands = vi.hoisted(() => ({
  start: (() => Promise.resolve({})) as (input: unknown) => Promise<unknown>,
  complete: (() => Promise.resolve({})) as (input: unknown) => Promise<unknown>,
}));

vi.mock("react-native", () => {
  const Container = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    ScrollView: Container,
    Pressable: (props: {
      children?: ReactNode;
      disabled?: boolean;
      accessibilityLabel?: string;
      accessibilityState?: { busy?: boolean };
      onPress?: () => void;
    }) => (
      <button
        type="button"
        aria-label={props.accessibilityLabel}
        aria-busy={props.accessibilityState?.busy}
        disabled={props.disabled}
        onClick={props.onPress}
      >
        {props.children}
      </button>
    ),
  };
});
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("expo-haptics", () => ({
  notificationAsync: async () => {},
  NotificationFeedbackType: { Success: "success" },
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({
    children,
    accessibilityRole,
  }: {
    children?: ReactNode;
    accessibilityRole?: string;
  }) => <span role={accessibilityRole}>{children}</span>,
  AppTextInput: (props: { value: string; onChangeText: (text: string) => void }) => (
    <input value={props.value} onChange={(event) => props.onChangeText(event.target.value)} />
  ),
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
vi.mock("../../components/ui/Sheet", () => ({
  Sheet: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../lib/openExternalUrl", () => ({ tryOpenExternalUrl: async () => true }));
vi.mock("../../state/threads", () => ({
  threadEnvironment: { mcpSignInStart: "start", mcpSignInComplete: "complete" },
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => null }));
vi.mock("../../state/server", () => ({ serverEnvironment: { settingsValueAtom: () => null } }));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => false }));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: "start" | "complete") => (input: unknown) => commands[command](input),
}));
vi.mock("@t3tools/client-runtime/errors", () => ({
  errorDisplayMessage: (error: unknown) => (error instanceof Error ? error.message : null),
}));
vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  isAtomCommandInterrupted: () => false,
  squashAtomCommandFailure: (result: { cause: unknown }) => result.cause,
}));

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

function renderSheet() {
  act(() =>
    root.render(
      <McpSignInSheet
        environmentId={EnvironmentId.make("here")}
        target={{
          threadId: ThreadId.make("thread"),
          providerThreadId: ProviderThreadId.make("provider-thread"),
          server: "linear",
        }}
        onClose={() => {}}
      />,
    ),
  );
}

function stubStart() {
  let answer!: (result: StartResult) => void;
  commands.start = () =>
    new Promise<unknown>((resolve) => {
      answer = resolve;
    });
  return (result: StartResult) => act(async () => answer(result));
}

const button = (label: string) =>
  container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const openButton = () => button("Open sign-in page")!;

it("shows Open sign-in page as busy while the sign-in starts", () => {
  stubStart();
  renderSheet();
  expect(openButton().getAttribute("aria-busy")).toBe("false");

  act(() => openButton().click());

  expect(openButton().getAttribute("aria-busy")).toBe("true");
  expect(openButton().disabled).toBe(true);
});

it("lets Open sign-in page be pressed again and shows the error after the start fails", async () => {
  const answer = stubStart();
  renderSheet();
  act(() => openButton().click());

  await answer({ _tag: "Failure", cause: new Error("The server refused the sign-in.") });

  expect(openButton().getAttribute("aria-busy")).toBe("false");
  expect(openButton().disabled).toBe(false);
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "The server refused the sign-in.",
  );
});

it("leaves the progress to Finish sign-in once the address is known", async () => {
  const answer = stubStart();
  renderSheet();
  act(() => openButton().click());
  await answer({ _tag: "Success", value: { authorizationUrl: "https://example.test/authorize" } });

  expect(openButton().getAttribute("aria-busy")).toBe("false");

  commands.complete = () => new Promise<unknown>(() => {});
  act(() => {
    const input = container.querySelector("input")!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      input,
      "http://127.0.0.1:1/callback?code=abc",
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  act(() => button("Finish sign-in")!.click());

  expect(button("Finish sign-in")!.getAttribute("aria-busy")).toBe("true");
  expect(openButton().getAttribute("aria-busy")).toBe("false");
  expect(openButton().disabled).toBe(true);
});

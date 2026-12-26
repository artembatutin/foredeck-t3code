/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { RegistryContext } from "@effect/atom-react";
import {
  NavigationContext,
  type NavigationProp,
  type ParamListBase,
} from "@react-navigation/native";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

// Each listing probes every linked machine, so the test counts the fetches it starts and cuts.
const fetches = vi.hoisted(() => ({
  started: 0,
  interrupted: 0,
  gate: Promise.resolve(),
  open: () => {},
  // What the next read answers: a list of link labels, or an error message.
  answer: { links: [] } as { links: ReadonlyArray<string> } | { error: string },
}));

vi.mock("@react-navigation/native", async () => {
  const { createRequire } = await import("node:module");
  const { realpathSync } = await import("node:fs");
  const require = createRequire(import.meta.url);
  const nativeRequire = createRequire(
    realpathSync(require.resolve("@react-navigation/native/package.json")),
  );
  // Use the shipped focus hook without importing the React Native view layer.
  const { NavigationContext, useFocusEffect }: typeof import("@react-navigation/native") =
    nativeRequire("@react-navigation/core");
  return { NavigationContext, useFocusEffect };
});
// What Forget may do, what it was asked and how it answers, and the dialogs it showed.
const unlinks = vi.hoisted(() => ({
  allowed: true,
  calls: [] as Array<unknown>,
  gate: Promise.resolve(),
  open: () => {},
  answer: { removed: true, endedThere: true } as
    | { removed: boolean; endedThere: boolean }
    | { error: string }
    | "interrupted",
  alerts: [] as Array<{
    title: string;
    message?: string;
    buttons?: ReadonlyArray<{ text?: string; style?: string; onPress?: () => void }>;
  }>,
}));
vi.mock("../../components/ui/Dialog", () => ({
  alert: (
    title: string,
    message?: string,
    buttons?: ReadonlyArray<{ text?: string; style?: string; onPress?: () => void }>,
  ) => {
    unlinks.alerts.push({ title, message, buttons });
  },
}));
const appState = vi.hoisted(() => ({ listeners: new Set<(state: string) => void>() }));

vi.mock("react-native", () => ({
  AppState: {
    addEventListener: (_event: "change", listener: (state: string) => void) => {
      appState.listeners.add(listener);
      return { remove: () => appState.listeners.delete(listener) };
    },
  },
  View: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("../../components/ui/Button", () => ({
  Button: (props: { label: string; disabled?: boolean; onPress: () => void }) => (
    <button type="button" disabled={props.disabled} onClick={props.onPress}>
      {props.label}
    </button>
  ),
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("../settings/components/SettingsSection", () => ({
  SettingsSection: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("../../state/entities", () => ({
  useEnvironmentServerConfig: () => ({
    environment: { capabilities: { peerLinks: true } },
    settings: { linkedEnvironmentsEnabled: true },
  }),
}));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => true }));
vi.mock("../../state/peerLinks", async () => {
  const { Atom } = await import("effect/reactivity");
  const EffectModule = await import("effect/Effect");
  const DateTimeModule = await import("effect/DateTime");
  const { TaggedError } = await import("effect/Data");
  class ListFailed extends TaggedError("ListFailed")<{ readonly message: string }> {}
  // Waits for the gate, as a list waits on its slowest linked machine.
  const list = Atom.make(
    EffectModule.gen(function* () {
      fetches.started += 1;
      yield* EffectModule.promise(() => fetches.gate);
      const answer = fetches.answer;
      if ("error" in answer) return yield* new ListFailed({ message: answer.error });
      return {
        links: answer.links.map((label) => ({
          environmentId: label,
          label,
          status: "expired" as const,
          expiresAt: DateTimeModule.makeUnsafe(0),
          lastError: null,
        })),
      };
    }).pipe(
      EffectModule.onInterrupt(() =>
        EffectModule.sync(() => {
          fetches.interrupted += 1;
        }),
      ),
    ),
  );
  class UnlinkFailed extends TaggedError("UnlinkFailed")<{ readonly message: string }> {}
  const unlink = {
    label: "test:unlink",
    permissionAtom: () => Atom.make(unlinks.allowed),
    run: (_registry: unknown, input: unknown) =>
      EffectModule.gen(function* () {
        unlinks.calls.push(input);
        yield* EffectModule.promise(() => unlinks.gate);
        const answer = unlinks.answer;
        if (answer === "interrupted") return yield* EffectModule.interrupt;
        if ("error" in answer) return yield* new UnlinkFailed({ message: answer.error });
        return answer;
      }),
  };
  return { peerLinkEnvironment: { list: () => list, unlink } };
});

import { LinkedEnvironmentsSection } from "./LinkedEnvironmentsSection";

function createNavigation() {
  const listeners = { focus: new Set<() => void>(), blur: new Set<() => void>() };
  let focused = true;
  return {
    value: {
      isFocused: () => focused,
      addListener: (event: keyof typeof listeners, listener: () => void) => {
        listeners[event].add(listener);
        return () => listeners[event].delete(listener);
      },
    } as unknown as NavigationProp<ParamListBase>,
    focus(next: boolean) {
      focused = next;
      act(() => {
        for (const listener of listeners[next ? "focus" : "blur"]) listener();
      });
    },
  };
}

function setup({ canUnlink = true } = {}) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  fetches.started = 0;
  fetches.interrupted = 0;
  fetches.answer = { links: [] };
  unlinks.allowed = canUnlink;
  unlinks.calls = [];
  unlinks.alerts = [];
  unlinks.answer = { removed: true, endedThere: true };
  unlinks.gate = new Promise((resolve) => {
    unlinks.open = resolve;
  });
  fetches.gate = new Promise((resolve) => {
    fetches.open = resolve;
  });
  const registry = AtomRegistry.make();
  const container = document.createElement("div");
  const root = createRoot(container);
  const navigation = createNavigation();
  act(() =>
    root.render(
      <RegistryContext.Provider value={registry}>
        <NavigationContext.Provider value={navigation.value}>
          <LinkedEnvironmentsSection
            environmentId={EnvironmentId.make("mac")}
            environmentLabel="Mac"
          />
        </NavigationContext.Provider>
      </RegistryContext.Provider>,
    ),
  );
  return {
    container,
    focus: navigation.focus,
    moveApp: (state: "active" | "background") =>
      act(() => {
        for (const listener of appState.listeners) listener(state);
      }),
    settle: () =>
      act(async () => {
        fetches.open();
        await fetches.gate;
      }),
    nextRead: () => {
      fetches.gate = new Promise((resolve) => {
        fetches.open = resolve;
      });
    },
    [Symbol.dispose]() {
      act(() => root.unmount());
      registry.dispose();
    },
  };
}

it("asks again on focus only once the list it is waiting for has answered", async () => {
  using screen = setup();
  // The first focus comes while the first fetch runs, which must not be cut and restarted.
  expect(fetches).toMatchObject({ started: 1, interrupted: 0 });
  screen.focus(false);
  screen.focus(true);
  expect(fetches).toMatchObject({ started: 1, interrupted: 0 });

  await screen.settle();
  screen.focus(false);
  screen.focus(true);
  expect(fetches).toMatchObject({ started: 2, interrupted: 0 });
});

it("asks again when the app comes back to the front on this screen", async () => {
  using screen = setup();
  await screen.settle();
  expect(fetches).toMatchObject({ started: 1, interrupted: 0 });
  fetches.gate = new Promise((resolve) => {
    fetches.open = resolve;
  });

  screen.moveApp("background");
  screen.moveApp("active");
  expect(fetches).toMatchObject({ started: 2, interrupted: 0 });

  // Coming back while that answer is still out must not cut it and start again.
  screen.moveApp("background");
  screen.moveApp("active");
  expect(fetches).toMatchObject({ started: 2, interrupted: 0 });
});

const tryAgainButton = (container: HTMLElement) =>
  [...container.querySelectorAll("button")].find((button) => button.textContent === "Try again");

it("says the list could not be loaded and reads it again on Try again", async () => {
  using screen = setup();
  fetches.answer = { error: "Mac is not answering." };
  await screen.settle();
  expect(screen.container.textContent).toContain("Could not load linked environments");
  expect(screen.container.textContent).toContain("Mac is not answering.");
  const button = tryAgainButton(screen.container);
  expect(button?.disabled).toBe(false);

  screen.nextRead();
  fetches.answer = { links: ["VPS"] };
  act(() => button?.click());
  expect(fetches.started).toBe(2);
  expect(tryAgainButton(screen.container)?.disabled).toBe(true);

  await screen.settle();
  expect(screen.container.textContent).not.toContain("Could not load linked environments");
  expect(screen.container.textContent).toContain("VPS");
});

it("keeps the links it holds listed under the error when a read fails", async () => {
  using screen = setup();
  fetches.answer = { links: ["VPS"] };
  await screen.settle();
  expect(screen.container.textContent).toContain("VPS");

  screen.nextRead();
  fetches.answer = { error: "Mac is not answering." };
  screen.moveApp("active");
  await screen.settle();
  expect(screen.container.textContent).toContain("Could not load linked environments");
  expect(screen.container.textContent).toContain("VPS");
});

it("renders nothing while the first read runs or when it answers no links", async () => {
  using screen = setup();
  expect(screen.container.textContent).toBe("");
  await screen.settle();
  expect(fetches.started).toBe(1);
  expect(screen.container.textContent).toBe("");
});

const forgetButton = (container: HTMLElement) =>
  [...container.querySelectorAll("button")].find((button) =>
    button.textContent?.startsWith("Forget"),
  );

async function listVps(options?: { canUnlink: boolean }) {
  const screen = setup(options);
  fetches.answer = { links: ["VPS"] };
  await screen.settle();
  expect(screen.container.textContent).toContain("VPS");
  return screen;
}

const choose = (text: string) =>
  act(() =>
    unlinks.alerts
      .at(-1)
      ?.buttons?.find((button) => button.text === text)
      ?.onPress?.(),
  );

it("offers Forget on a listed link when the connection may unlink", async () => {
  using screen = await listVps();
  expect(forgetButton(screen.container)?.disabled).toBe(false);
});

it("offers no Forget when the connection may not unlink", async () => {
  using screen = await listVps({ canUnlink: false });
  expect(forgetButton(screen.container)).toBeUndefined();
});

it("asks before forgetting and does nothing on Cancel", async () => {
  using screen = await listVps();
  act(() => forgetButton(screen.container)?.click());
  expect(unlinks.alerts).toHaveLength(1);
  const [question] = unlinks.alerts;
  expect(question?.title).toBe("Forget VPS?");
  expect(question?.message).toBe(
    "Agents here stop working there, and their session on VPS ends too if it answers.",
  );
  expect(question?.buttons?.map((button) => button.style)).toEqual(["cancel", "destructive"]);
  choose("Cancel");
  expect(unlinks.calls).toEqual([]);
  expect(unlinks.alerts).toHaveLength(1);
});

it("forgets the link once on confirm, disabled while it runs", async () => {
  using screen = await listVps();
  act(() => forgetButton(screen.container)?.click());
  choose("Forget");
  expect(unlinks.calls).toEqual([{ environmentId: "mac", input: { environmentId: "VPS" } }]);
  expect(forgetButton(screen.container)?.disabled).toBe(true);
  await act(async () => {
    unlinks.open();
    await unlinks.gate;
  });
  expect(forgetButton(screen.container)?.disabled).toBe(false);
  expect(unlinks.calls).toHaveLength(1);
  // Both ends answered, so nothing more is said.
  expect(unlinks.alerts).toHaveLength(1);
});

async function forgetAnswering(answer: (typeof unlinks)["answer"]) {
  const screen = await listVps();
  unlinks.answer = answer;
  act(() => forgetButton(screen.container)?.click());
  choose("Forget");
  await act(async () => {
    unlinks.open();
    await unlinks.gate;
  });
  return screen;
}

it("says the other machine did not answer when its session there may still run", async () => {
  using _screen = await forgetAnswering({ removed: true, endedThere: false });
  expect(unlinks.alerts.at(-1)).toMatchObject({
    title: "VPS did not answer",
    message: 'Revoke "T3 Code · …" in VPS\'s Sharing & access to end the session there too.',
  });
});

it("shows why forgetting failed", async () => {
  using _screen = await forgetAnswering({ error: "VPS link is busy." });
  expect(unlinks.alerts.at(-1)).toMatchObject({
    title: "Could not forget the link",
    message: "VPS link is busy.",
  });
});

it("says nothing when the dropped connection interrupted the request", async () => {
  using _screen = await forgetAnswering("interrupted");
  expect(unlinks.alerts).toHaveLength(1);
});

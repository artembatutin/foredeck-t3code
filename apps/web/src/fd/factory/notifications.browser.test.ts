import type { AnyRouter } from "@tanstack/react-router";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { workItemLinkTarget } from "@t3tools/client-runtime/fd/work-management";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";

import { stubGlobal } from "../../../test/render";
import type { FactoryBlockedDelivery, FactoryBlockedFleet } from "./notifications";

const state = vi.hoisted(() => ({
  mode: "notifications",
  navigate: vi.fn(),
  sound: vi.fn(),
  badge: vi.fn(),
  settingsListeners: new Set<() => void>(),
}));
vi.mock(import("./blockedFleet"), async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    factoryBlockedFleetAtom: Atom.make<FactoryBlockedFleet>({ read: [], known: [], blocked: [] }),
  };
});
vi.mock(import("../../state/presentation"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentSummaries: {
      ...actual.environmentSummaries,
      get environmentIdsAtom() {
        return noEnvironmentsAtom as never;
      },
    },
  };
});
vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  subscribeClientSettings: ((listener: () => void) => {
    state.settingsListeners.add(listener);
    return () => state.settingsListeners.delete(listener);
  }) as never,
  getClientSettings: (() => ({
    notificationMode: state.mode,
    inAppNotificationsEnabled: false,
  })) as never,
}));
vi.mock(import("../../threadNotifications"), async (original) => ({
  ...(await original()),
  playNotificationSound: state.sound,
  unlockNotificationAudio: vi.fn(),
  setNotificationBadge: state.badge,
}));

import { startThreadNotifications } from "../../components/ThreadNotificationCoordinator";
import { factoryBlockedFleetAtom } from "./blockedFleet";

const environmentId = EnvironmentId.make("env");
const noEnvironmentsAtom = Atom.make<ReadonlyArray<EnvironmentId>>([]);

const delivery: FactoryBlockedDelivery = {
  environmentId,
  deliveryId: FactoryDeliveryId.make("delivery-1"),
  projectId: ProjectId.make("project"),
  itemRef: {
    sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
    itemId: WorkItemId.make("fd-abc123"),
  },
  itemKey: "fd-abc123",
  title: "Ship the thing",
  needsYou: "The merge was refused. Resolve the conflict and resume.",
};

class TestNotification extends EventTarget {
  static permission = "granted";
  static sent: TestNotification[] = [];
  close = vi.fn();
  constructor(
    readonly title: string,
    readonly options: NotificationOptions,
  ) {
    super();
    TestNotification.sent.push(this);
  }
}

let focused = false;

function setup() {
  vi.clearAllMocks();
  const stack = new AsyncDisposableStack();
  const registry = AtomRegistry.make();
  stack.defer(() => registry.dispose());
  state.mode = "notifications";
  state.settingsListeners.clear();
  TestNotification.sent = [];
  stack.use(stubGlobal("Notification", TestNotification));
  stack.use(vi.spyOn(window, "focus").mockImplementation(() => undefined));
  focused = false;
  stack.use(vi.spyOn(document, "hasFocus").mockImplementation(() => focused));
  const router = {
    state: { matches: [{ params: {} }] },
    navigate: state.navigate,
    subscribe: () => () => undefined,
  } as unknown as AnyRouter;
  return {
    start: () => {
      stack.defer(startThreadNotifications(registry, router));
    },
    fleet: (...blocked: ReadonlyArray<FactoryBlockedDelivery>) =>
      registry.set(factoryBlockedFleetAtom as Atom.Writable<FactoryBlockedFleet>, {
        read: [environmentId],
        known: [environmentId],
        blocked,
      }),
    changeSettings: () => {
      for (const listener of state.settingsListeners) listener();
    },
    [Symbol.asyncDispose]: () => stack.disposeAsync(),
  };
}

it("notifies once when a delivery blocks and withdraws it when the delivery resumes", async () => {
  await using app = setup();
  app.start();
  app.fleet();
  app.fleet(delivery);
  expect(TestNotification.sent.map(({ title, options }) => [title, options.body])).toEqual([
    ["fd-abc123 Ship the thing", "The merge was refused."],
  ]);
  expect(state.badge).toHaveBeenLastCalledWith(1);

  app.fleet({ ...delivery, needsYou: "The merge was refused. Still." });
  expect(TestNotification.sent).toHaveLength(1);
  expect(state.badge).toHaveBeenLastCalledWith(1);

  app.fleet();
  expect(TestNotification.sent[0]!.close).toHaveBeenCalled();
  expect(state.badge).toHaveBeenLastCalledWith(0);

  app.fleet(delivery);
  expect(TestNotification.sent).toHaveLength(2);
  expect(state.badge).toHaveBeenLastCalledWith(1);
});

it("does not notify for deliveries already blocked when first read", async () => {
  await using app = setup();
  app.start();
  app.fleet(delivery);
  expect(TestNotification.sent).toHaveLength(0);
});

it("opens the delivery's item in Work when its notification is clicked", async () => {
  await using app = setup();
  app.start();
  app.fleet();
  app.fleet(delivery);
  TestNotification.sent[0]!.dispatchEvent(new Event("click"));
  expect(state.navigate).toHaveBeenCalledWith(
    workItemLinkTarget({
      environmentId,
      projectId: delivery.projectId,
      ref: delivery.itemRef,
    }),
  );
  expect(state.navigate.mock.calls[0]![0]).toMatchObject({
    to: "/work",
    search: { item: "6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4:fd-abc123" },
  });
  expect(state.badge).toHaveBeenLastCalledWith(0);
});

it("stays silent when notifications are off", async () => {
  await using app = setup();
  state.mode = "off";
  app.start();
  app.fleet();
  app.fleet(delivery);
  expect(TestNotification.sent).toHaveLength(0);
  expect(state.sound).not.toHaveBeenCalled();
  expect(state.badge).not.toHaveBeenCalledWith(1);

  state.mode = "notifications";
  app.changeSettings();
  app.fleet();
  app.fleet(delivery);
  expect(TestNotification.sent).toHaveLength(1);
});

it("stays silent while the window is focused", async () => {
  await using app = setup();
  focused = true;
  app.start();
  app.fleet();
  app.fleet(delivery);
  expect(TestNotification.sent).toHaveLength(0);

  focused = false;
  app.fleet();
  app.fleet(delivery);
  expect(TestNotification.sent).toHaveLength(1);
});

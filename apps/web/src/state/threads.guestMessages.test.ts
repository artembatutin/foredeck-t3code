import { PrimaryConnectionTarget } from "@t3tools/client-runtime/connection";
import { canSnooze } from "@t3tools/client-runtime/state/thread-settled";
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import { createEnvironmentThreadShellAtoms } from "@t3tools/client-runtime/state/threads";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";

import { resolveThreadStatusPill } from "../components/Sidebar.logic";
import { makeThreadProjectionFixture } from "../test-fixtures";
import "./threads";

type ShellAtomsInput = Parameters<typeof createEnvironmentThreadShellAtoms>[0];

const shellInputs = vi.hoisted((): Array<ShellAtomsInput> => []);
vi.mock("@t3tools/client-runtime/state/threads", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@t3tools/client-runtime/state/threads")>();
  return {
    ...actual,
    createEnvironmentThreadShellAtoms: (input: ShellAtomsInput) => {
      shellInputs.push(input);
      return actual.createEnvironmentThreadShellAtoms(input);
    },
  };
});

it("web shells raise no guest request, since web and desktop cannot answer one", () => {
  const webInput = shellInputs.at(-1)!;
  const environmentId = EnvironmentId.make("environment");
  const thread: OrchestrationV2ThreadShell = {
    ...makeThreadProjectionFixture().thread,
    latestRunId: null,
    activeRunId: null,
    status: "idle",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    pendingGuestMessageCount: 1,
  };
  const snapshot: OrchestrationV2ShellSnapshot = {
    schemaVersion: 1,
    snapshotSequence: 0,
    projects: [],
    archivedThreads: [],
    threads: [thread],
  };
  const shells = createEnvironmentThreadShellAtoms({
    ...webInput,
    catalogValueAtom: Atom.make({
      isReady: true,
      entries: new Map([
        [
          environmentId,
          {
            target: new PrimaryConnectionTarget({
              environmentId,
              label: "Environment",
              httpBaseUrl: "https://example.test",
              wsBaseUrl: "wss://example.test",
            }),
            profile: Option.none(),
            enabled: true,
          },
        ],
      ]),
    }),
    connectionPhaseAtom: () => Atom.make("connected" as const),
    snapshotAtom: () => Atom.make(snapshot),
    hiddenThreadTagsAtom: () => Atom.make(null),
  });
  const registry = AtomRegistry.make();
  const shell = registry.get(shells.threadShellAtom({ environmentId, threadId: thread.id }))!;
  registry.dispose();

  // Every rule that reads the count, the inbox's included, sees none waiting.
  expect(shell.pendingGuestMessageCount).toBe(0);
  expect(resolveThreadListStatus(shell)).not.toBe("request");
  expect(resolveThreadStatusPill({ thread: shell })?.dotClass).not.toBe("bg-guest");
  expect(canSnooze(shell, { now: "2026-01-01T00:00:00.000Z" })).toBe(true);
});

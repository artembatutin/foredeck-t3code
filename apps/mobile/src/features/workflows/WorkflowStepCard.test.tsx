/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { expect, it } from "@effect/vitest";
import type { WorkflowBeat } from "@t3tools/client-runtime/workflows";
import { ScheduledTaskError } from "@t3tools/contracts/scheduledTask";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { getMessages } from "gt-react-native";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { vi } from "vite-plus/test";

import { BeatCard, reportFailure } from "./WorkflowStepCard";

const { alert } = vi.hoisted(() => ({ alert: vi.fn() }));

vi.mock("react-native", () => {
  const Container = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return { Platform: { OS: "ios" }, Pressable: Container, Text: Container, View: Container };
});
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/Button", () => ({ Button: () => null }));
vi.mock("../../components/ui/Dialog", () => ({ alert }));
vi.mock("../../components/RelativeTime", () => ({ RelativeTime: () => null }));
vi.mock("../../state/environments", () => ({ useEnvironments: () => ({ environments: [] }) }));
vi.mock("../../state/peerLinks", () => ({ useLinkedEnvironments: () => new Map() }));
vi.mock("../threads/useOpenLinkedThread", () => ({ useOpenLinkedThreadRead: () => undefined }));

const asked = (result: WorkflowBeat["result"]): WorkflowBeat => ({
  kind: "ask",
  name: "wanted",
  status: "completed",
  attempts: 1,
  detail: null,
  result,
  said: null,
  ahead: undefined,
  startMs: 0,
  endMs: 1000,
  thread: null,
  childRun: null,
  parallel: false,
});

it("names what a running step waits on, as its timeline row does", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const status = (kind: WorkflowBeat["kind"]) => {
    act(() =>
      root.render(
        <BeatCard
          beat={{ ...asked(null), kind, status: "running" }}
          sessionId={null}
          onOpenThread={null}
          onOpenRun={() => {}}
        />,
      ),
    );
    return container.textContent;
  };
  try {
    expect(status("ask")).toContain("Needs you");
    expect(status("ask")).not.toContain("Working");
    expect(status("sleep")).toContain("Sleeping");
    expect(status("sleep")).not.toContain("Working");
    expect(status("wait")).toContain("Waiting");
    expect(status("queue")).toContain("Queued");
    expect(status("agent")).toContain("Working");
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

/** The alert waits for the message resolver, so this resolves it once more behind it. */
async function report(...args: Parameters<typeof reportFailure>) {
  alert.mockReset();
  reportFailure(...args);
  await getMessages();
}

it("alerts a failed request with the error's message alone, and nothing when interrupted", async () => {
  await report(
    "Could not resume the run",
    AsyncResult.failure(Cause.fail(new ScheduledTaskError({ message: "Run not found." }))),
  );
  expect(alert).toHaveBeenCalledExactlyOnceWith("Could not resume the run", "Run not found.");
  await report("Could not cancel the run", AsyncResult.failure(Cause.fail({ code: 404 })));
  expect(alert).toHaveBeenCalledExactlyOnceWith(
    "Could not cancel the run",
    "The environment request failed.",
  );
  await report("Could not cancel the run", AsyncResult.failure(Cause.interrupt()));
  expect(alert).not.toHaveBeenCalled();
});

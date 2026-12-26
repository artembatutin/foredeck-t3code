/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { expect, it } from "@effect/vitest";
import { ScheduledTaskError } from "@t3tools/contracts/scheduledTask";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { getMessages } from "gt-react-native";
import type { ReactNode } from "react";
import { vi } from "vite-plus/test";

import { reportFailure } from "./WorkflowStepCard";

const { alert } = vi.hoisted(() => ({ alert: vi.fn() }));

vi.mock("react-native", () => {
  const Container = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return { Platform: { OS: "ios" }, Pressable: Container, Text: Container, View: Container };
});
vi.mock("../../components/ui/AppText", () => ({ AppText: () => null }));
vi.mock("../../components/ui/Button", () => ({ Button: () => null }));
vi.mock("../../components/ui/Dialog", () => ({ alert }));
vi.mock("../../components/RelativeTime", () => ({ RelativeTime: () => null }));
vi.mock("../../state/environments", () => ({ useEnvironments: () => ({ environments: [] }) }));
vi.mock("../../state/peerLinks", () => ({ useLinkedEnvironments: () => new Map() }));
vi.mock("../threads/useOpenLinkedThread", () => ({ useOpenLinkedThreadRead: () => undefined }));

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

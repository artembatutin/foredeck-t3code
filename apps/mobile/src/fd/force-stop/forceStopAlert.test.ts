import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestrationV2ForceStopThreadError } from "@t3tools/contracts/orchestrationV2";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as RpcClientError from "effect/rpc/RpcClientError";
import * as Socket from "effect/socket/Socket";
import { mSource } from "gt-react-native";
import { describe, expect, it } from "vite-plus/test";

import { forceStopAlert as alertFor } from "./forceStopAlert";

const forceStopAlert = (result: Parameters<typeof alertFor>[0]) => alertFor(result, mSource);

const SRC = NodePath.resolve(import.meta.dirname, "../..");
const success = (
  outcome: "killed" | "released" | "releasing" | "shared",
  sharedWithThreadIds: ReadonlyArray<string> = [],
) =>
  AsyncResult.success({
    outcome,
    sharedWithThreadIds: sharedWithThreadIds.map((id) => ThreadId.make(id)),
  });

describe("forceStopAlert", () => {
  it("gives a failure's display message without its class name", () => {
    const error = new OrchestrationV2ForceStopThreadError({
      threadId: ThreadId.make("thread-1"),
      reason: "superseded",
    });
    expect(forceStopAlert(AsyncResult.failure(Cause.fail(error)))).toEqual({
      title: "Could not force stop the agent",
      message: "A new turn started, so nothing was force stopped.",
    });
  });

  it("gives the title alone when the failure has no readable message", () => {
    expect(forceStopAlert(AsyncResult.failure(Cause.fail(new Error("  "))))).toEqual({
      title: "Could not force stop the agent",
    });
  });

  it("says the connection dropped when the socket closed", () => {
    const cause = Cause.fail(
      new RpcClientError.RpcClientError({ reason: new Socket.SocketCloseError({ code: 1006 }) }),
    );
    expect(forceStopAlert(AsyncResult.failure(cause))).toEqual({
      title: "Could not force stop the agent",
      message: "The connection dropped before this finished.",
    });
  });

  it("alerts nothing for an interrupted request", () => {
    expect(forceStopAlert(AsyncResult.failure(Cause.interrupt()))).toBeNull();
  });

  it("says the agent is still shutting down for releasing", () => {
    expect(forceStopAlert(success("releasing"))).toEqual({
      title: "Turn stopped; the agent is still shutting down",
    });
  });

  it("says the shared agent process kept running and how many threads share it", () => {
    expect(forceStopAlert(success("shared", ["thread-2", "thread-3"]))).toEqual({
      title: "Turn stopped; the agent process kept running",
      message: "It is shared with 2 working threads. Stop those to free it.",
    });
  });

  it.each(["killed", "released"] as const)("alerts nothing for %s", (outcome) => {
    expect(forceStopAlert(success(outcome))).toBeNull();
  });

  it.each(["features/home/HostPressurePill.tsx", "features/threads/ThreadDetailScreen.tsx"])(
    "%s alerts through forceStopAlert",
    (file) => {
      const source = NodeFS.readFileSync(NodePath.join(SRC, file), "utf8");
      expect(source.includes("forceStopAlert(result, ")).toBe(true);
    },
  );
});

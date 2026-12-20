import { Cause } from "effect";
import { RpcClientError } from "effect/rpc";
import * as Socket from "effect/socket/Socket";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";

import { assignmentActionError } from "./assignmentActionError";

describe("assignmentActionError", () => {
  it("gives the server's reason alone", () => {
    const result = AsyncResult.failure(
      Cause.fail(new Error("The Factory delivery has already ended.")),
    );
    expect(assignmentActionError("stop", result)).toBe("The Factory delivery has already ended.");
  });

  it("gives the action's sentence when the failure has an empty message", () => {
    const result = AsyncResult.failure(Cause.fail(new Error("  ")));
    expect(assignmentActionError("cancel", result)).toBe(
      "Could not cancel this assignment. Check the connection and try again.",
    );
  });

  it("gives the action's sentence when the connection cut the request off", () => {
    const result = AsyncResult.failure(Cause.interrupt());
    expect(assignmentActionError("resume", result)).toBe(
      "Could not resume this assignment. Check the connection and try again.",
    );
  });

  it("gives the action's sentence when the socket dropped with a protocol error", () => {
    const result = AsyncResult.failure(
      Cause.fail(
        new RpcClientError.RpcClientError({ reason: new Socket.SocketCloseError({ code: 1006 }) }),
      ),
    );
    expect(assignmentActionError("stop", result)).toBe(
      "Could not stop this assignment. Check the connection and try again.",
    );
  });
});

import { GitCommandError } from "@t3tools/contracts/git";
import * as Cause from "effect/Cause";
import * as RpcClientError from "effect/rpc/RpcClientError";
import * as Socket from "effect/socket/Socket";
import { describe, expect, it } from "vite-plus/test";

import { formatEnvironmentQueryError } from "./query";

// Pins the text of the pin, pull, Git action, open-in-editor and device shutdown failure
// alerts, which all show what this answers; only the pin alert has its own test.
describe("formatEnvironmentQueryError", () => {
  it("gives a tagged error's message without its class name", () => {
    const error = new GitCommandError({
      operation: "pull",
      command: "git pull",
      cwd: "/repo",
      detail: "no upstream",
    });
    expect(String(error)).toMatch(/^GitCommandError: /);
    expect(formatEnvironmentQueryError(Cause.fail(error))).toBe(error.message);
  });

  it("gives a plain error's message alone", () => {
    expect(formatEnvironmentQueryError(Cause.fail(new Error("boom")))).toBe("boom");
  });

  it("says the connection dropped for an interrupt-only cause", () => {
    expect(formatEnvironmentQueryError(Cause.interrupt())).toBe(
      "The connection dropped before this finished.",
    );
  });

  it("says the connection dropped when the socket's protocol error beats the interrupt", () => {
    const error = new RpcClientError.RpcClientError({
      reason: new Socket.SocketCloseError({ code: 1006 }),
    });
    const text = formatEnvironmentQueryError(Cause.fail(error));
    expect(text).toBe("The connection dropped before this finished.");
    expect(text).not.toContain("SocketCloseError");
  });

  it("says the request failed for a failure that is not an Error", () => {
    expect(formatEnvironmentQueryError(Cause.fail({ reason: "opaque" }))).toBe(
      "The environment request failed.",
    );
  });
});

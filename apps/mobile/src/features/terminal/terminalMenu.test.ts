import { describe, expect, it } from "vite-plus/test";

import { DEFAULT_TERMINAL_ID, TerminalSessionLookupError } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";

import { getTerminalLabel } from "@t3tools/shared/terminalLabels";

import {
  basename,
  closeTerminalFailureMessage,
  closeTerminalMenuRow,
  newTerminalMenuSubtitle,
  nextOpenTerminalId,
  previousLiveTerminalId,
  projectScriptMenuSubtitle,
  resolveProjectScriptTerminalId,
  threadNewTerminalMenuSubtitle,
  type TerminalMenuSession,
} from "./terminalMenu";

function makeMenuSession(input: {
  readonly terminalId: string;
  readonly status: TerminalMenuSession["status"];
}): TerminalMenuSession {
  return {
    terminalId: input.terminalId,
    cwd: null,
    status: input.status,
    hasRunningSubprocess: false,
    displayLabel: getTerminalLabel(input.terminalId),
    updatedAt: null,
  };
}

describe("nextOpenTerminalId", () => {
  it("allocates separate terminals on repeated visits without readable metadata", () => {
    const first = nextOpenTerminalId({
      listedTerminalIds: [],
      uniqueSuffix: "783c91cc-a413-47c7-8312-c2a5a1f05e40",
    });
    const nextVisit = nextOpenTerminalId({
      listedTerminalIds: [],
      uniqueSuffix: "102315fc-ceef-45c4-b978-c4d4947d3c26",
    });
    expect(first).not.toBe(DEFAULT_TERMINAL_ID);
    expect(nextVisit).not.toBe(first);
  });

  it("avoids the mounted primary tab when the session list is still empty", () => {
    expect(
      nextOpenTerminalId({
        listedTerminalIds: [],
        activeRouteTerminalId: DEFAULT_TERMINAL_ID,
      }),
    ).toBe("term-2");
  });
});

describe("previousLiveTerminalId", () => {
  it("prefers the nearest live session below the exited id", () => {
    expect(
      previousLiveTerminalId({
        sessions: [
          makeMenuSession({ terminalId: DEFAULT_TERMINAL_ID, status: "running" }),
          makeMenuSession({ terminalId: "term-2", status: "running" }),
          makeMenuSession({ terminalId: "term-3", status: "exited" }),
          makeMenuSession({ terminalId: "term-4", status: "running" }),
        ],
        exitedTerminalId: "term-3",
      }),
    ).toBe("term-2");
  });

  it("falls back to the nearest live session above when the exited id was lowest", () => {
    expect(
      previousLiveTerminalId({
        sessions: [
          makeMenuSession({ terminalId: DEFAULT_TERMINAL_ID, status: "exited" }),
          makeMenuSession({ terminalId: "term-2", status: "starting" }),
          makeMenuSession({ terminalId: "term-4", status: "running" }),
        ],
        exitedTerminalId: DEFAULT_TERMINAL_ID,
      }),
    ).toBe("term-2");
  });
});

describe("resolveProjectScriptTerminalId", () => {
  it("never targets an unseen default terminal when metadata is unavailable", () => {
    const terminalId = resolveProjectScriptTerminalId({
      existingTerminalIds: [],
      hasRunningTerminal: false,
      uniqueSuffix: "783c91cc-a413-47c7-8312-c2a5a1f05e40",
    });
    expect(terminalId).not.toBe(DEFAULT_TERMINAL_ID);
  });
});

describe("basename", () => {
  it.each([
    ["C:\\wt\\repo\\", "repo"],
    ["/home/u/repo/", "repo"],
    ["/home/u/team\\repo", "team\\repo"],
    ["/", "/"],
  ])("names %s as %s", (input, expected) => {
    expect(basename(input)).toBe(expected);
  });
});

describe("newTerminalMenuSubtitle", () => {
  it("says the connection can view but not start terminals when it cannot operate them", () => {
    expect(
      newTerminalMenuSubtitle({ canOperateTerminal: false, workspaceRoot: "/home/u/repo" }),
    ).toBe("This connection can view terminals but cannot start them.");
  });

  it("names the workspace folder when the connection can operate terminals", () => {
    expect(
      newTerminalMenuSubtitle({ canOperateTerminal: true, workspaceRoot: "/home/u/repo/" }),
    ).toBe("Start another shell in repo");
  });

  it("says this workspace when there is no workspace root", () => {
    expect(newTerminalMenuSubtitle({ canOperateTerminal: true, workspaceRoot: null })).toBe(
      "Start another shell in this workspace",
    );
  });
});

describe("closeTerminalMenuRow", () => {
  it("gives iOS an enabled row when the connection can operate terminals", () => {
    expect(closeTerminalMenuRow({ platform: "ios", canOperateTerminal: true })).toEqual({
      disabled: false,
    });
  });

  it("gives iOS a disabled row on a view-only connection", () => {
    expect(closeTerminalMenuRow({ platform: "ios", canOperateTerminal: false })).toEqual({
      disabled: true,
    });
  });

  it("gives Android no row, since its app bar button closes the terminal", () => {
    expect(closeTerminalMenuRow({ platform: "android", canOperateTerminal: true })).toBeNull();
    expect(closeTerminalMenuRow({ platform: "android", canOperateTerminal: false })).toBeNull();
  });
});

describe("closeTerminalFailureMessage", () => {
  it("answers a failed close with the error's message alone", () => {
    const message = closeTerminalFailureMessage(
      AsyncResult.failure(
        Cause.fail(new TerminalSessionLookupError({ threadId: "thread-1", terminalId: "term-2" })),
      ),
    );
    expect(message).toBe("Unknown terminal thread: thread-1, terminal: term-2");
    expect(message).not.toContain("TerminalSessionLookupError");
  });

  it("answers null for an interrupted close", () => {
    expect(closeTerminalFailureMessage(AsyncResult.failure(Cause.interrupt()))).toBeNull();
  });

  it("answers null for a close that succeeds", () => {
    expect(closeTerminalFailureMessage(AsyncResult.success(undefined))).toBeNull();
  });
});

describe("threadNewTerminalMenuSubtitle", () => {
  it("says the connection can view but not start terminals when it cannot operate them", () => {
    expect(threadNewTerminalMenuSubtitle({ canOperateTerminal: false })).toBe(
      "This connection can view terminals but cannot start them.",
    );
  });

  it("invites another shell for the thread when the connection can operate terminals", () => {
    expect(threadNewTerminalMenuSubtitle({ canOperateTerminal: true })).toBe(
      "Start another shell for this thread",
    );
  });
});

describe("projectScriptMenuSubtitle", () => {
  it("says the connection cannot run scripts when it cannot operate terminals", () => {
    expect(projectScriptMenuSubtitle({ canOperateTerminal: false, command: "bun test" })).toBe(
      "This connection can view terminals but cannot run scripts.",
    );
  });

  it("shows the script's command when the connection can operate terminals", () => {
    expect(projectScriptMenuSubtitle({ canOperateTerminal: true, command: "bun test" })).toBe(
      "bun test",
    );
  });
});

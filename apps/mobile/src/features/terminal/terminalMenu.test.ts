import { describe, expect, it } from "vite-plus/test";

import type { ProjectScript } from "@t3tools/contracts/project";
import { DEFAULT_TERMINAL_ID, TerminalSessionLookupError } from "@t3tools/contracts/terminal";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import { getTerminalLabel } from "@t3tools/shared/terminalLabels";

import { menuActionsFromAppBarItems } from "../../components/ui/menuActionItems";
import {
  buildThreadTerminalMenu,
  closeTerminalFailureMessage,
  closeTerminalMenuRow,
  newTerminalMenuSubtitle,
  nextOpenTerminalId,
  previousLiveTerminalId,
  projectScriptMenuSubtitle,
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
});

describe("buildThreadTerminalMenu", () => {
  const scripts: ReadonlyArray<ProjectScript> = [
    {
      id: "setup",
      name: "Setup Worktree",
      command: "bash scripts/t3-setup.sh",
      icon: "configure",
      runOnWorktreeCreate: true,
    },
    {
      id: "archive",
      name: "Archive Worktree",
      command: "bash scripts/t3-archive.sh",
      icon: "configure",
      runOnWorktreeCreate: false,
      runOnSettle: true,
    },
  ];

  it("places terminal sessions and Open new terminal before project scripts", () => {
    const menu = buildThreadTerminalMenu({
      canOpenTerminal: true,
      canOperateTerminal: true,
      projectScripts: scripts,
      terminalSessions: [makeMenuSession({ terminalId: DEFAULT_TERMINAL_ID, status: "running" })],
      onOpenTerminal: () => {},
      onOpenNewTerminal: () => {},
      onRunProjectScript: async () => {},
    });

    expect(menu).not.toBeNull();
    expect(menu!.items.map((section) => section.id)).toEqual(["terminals", "scripts"]);
    expect(menuActionsFromAppBarItems(menu!.items).map((action) => action.id)).toEqual([
      `terminal-${DEFAULT_TERMINAL_ID}`,
      "terminal-new",
      "script-setup",
      "script-archive",
    ]);
  });

  it("places Open new terminal before the empty project scripts placeholder", () => {
    const menu = buildThreadTerminalMenu({
      canOpenTerminal: true,
      canOperateTerminal: true,
      projectScripts: [],
      terminalSessions: [],
      onOpenTerminal: () => {},
      onOpenNewTerminal: () => {},
      onRunProjectScript: async () => {},
    });

    expect(menu).not.toBeNull();
    expect(menuActionsFromAppBarItems(menu!.items).map((action) => action.id)).toEqual([
      "terminal-new",
      "script-none",
    ]);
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

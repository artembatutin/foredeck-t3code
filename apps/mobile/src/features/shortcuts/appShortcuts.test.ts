import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { mSource } from "gt-react-native";
import { describe, expect, it } from "vite-plus/test";

import type { RecentThreadShortcut } from "../../persistence/imperative";
import { buildShortcutActions, shortcutHref, withRecentThreadShortcut } from "./appShortcuts";

function thread(suffix: string, title = `Thread ${suffix}`): RecentThreadShortcut {
  return { environmentId: `env-${suffix}`, threadId: `thread-${suffix}`, title };
}

describe("withRecentThreadShortcut", () => {
  it("moves a reopened thread to the front without duplicating it", () => {
    const next = withRecentThreadShortcut([thread("a"), thread("b")], thread("b"));
    expect(next.map((entry) => entry.threadId)).toEqual(["thread-b", "thread-a"]);
  });
});

const SRC = NodePath.resolve(import.meta.dirname, "../..");

describe("buildShortcutActions", () => {
  it("titles the shortcut that starts a thread New thread", () => {
    const actions = buildShortcutActions([], mSource);
    expect(actions).toHaveLength(1);
    expect(actions[0]?.title).toBe("New thread");
  });
});

describe("compose buttons", () => {
  it.each([
    "features/layout/workspace/WorkspaceListEmptyDetail.tsx",
    "features/layout/workspace/useWorkspaceCompose.ts",
  ])("%s calls starting a thread New thread, not New task or New chat", (file) => {
    const source = NodeFS.readFileSync(NodePath.join(SRC, file), "utf8");
    expect(source).toContain("New thread");
    expect(source).not.toContain("New task");
    expect(source).not.toContain("New chat");
  });
});

describe("shortcutHref", () => {
  it("accepts exactly the destinations shortcuts can produce", () => {
    expect(shortcutHref({ id: "x", title: "x", params: { href: "/new" } })).toBe("/new");
    expect(shortcutHref({ id: "x", title: "x", params: { href: "/threads/env-1/thread-2" } })).toBe(
      "/threads/env-1/thread-2",
    );
    expect(
      shortcutHref({ id: "x", title: "x", params: { href: "/threads/env%201/thread%2F2" } }),
    ).toBe("/threads/env%201/thread%2F2");
  });
});

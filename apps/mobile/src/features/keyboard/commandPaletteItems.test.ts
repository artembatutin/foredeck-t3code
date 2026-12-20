import { describe, expect, it } from "vite-plus/test";

import {
  commandPaletteItemIcon,
  filterCommandPaletteItems,
  type CommandPaletteItem,
} from "./commandPaletteItems";

const NOW = Date.UTC(2026, 9, 23);

function item(
  key: string,
  title: string,
  kind: CommandPaletteItem["kind"],
  searchTerms: string[] = [],
): CommandPaletteItem {
  return {
    key,
    title,
    kind,
    searchTerms,
    ...(kind === "thread" ? { threadSearch: { title, activityAt: NOW } } : {}),
    run: () => {},
  };
}

const items = [
  item("new", "New thread in…", "action", ["project", "create"]),
  item("settings", "Open settings", "action", ["preferences"]),
  item("project", "Mobile app", "project", ["/workspaces/mobile", "new thread"]),
  item("siva:one", "Keyboard shortcuts", "thread"),
  item("mac:one", "Mobile app layout", "thread"),
];
const keys = (results: ReadonlyArray<{ readonly key: string }>) =>
  results.map((entry) => entry.key);

describe("filterCommandPaletteItems", () => {
  it("ranks like the web palette, whole words first, with every token required", () => {
    // A thread active today outranks a project that matches as well, but not
    // one whose whole name was typed.
    expect(keys(filterCommandPaletteItems(items, "mobile", [], NOW))).toEqual([
      "mac:one",
      "project",
    ]);
    expect(keys(filterCommandPaletteItems(items, " MOBILE app ", [], NOW))).toEqual([
      "project",
      "mac:one",
    ]);
    expect(keys(filterCommandPaletteItems(items, "keyboard short", [], NOW))).toEqual(["siva:one"]);
  });

  it("lists message matches after the other results, once, except in actions-only mode", () => {
    const results = filterCommandPaletteItems(items, "layout", ["siva:one", "mac:one"], NOW);
    expect(results.map((entry) => [entry.key, entry.fromMessages ?? false])).toEqual([
      ["mac:one", false],
      ["siva:one", true],
    ]);
    expect(filterCommandPaletteItems(items, "> layout", ["siva:one"], NOW)).toEqual([]);
  });
});

describe("commandPaletteItemIcon", () => {
  it("gives the scheduled tasks, hand-off, move and triage commands their own icon", () => {
    expect(commandPaletteItemIcon(item("scheduledTasks", "Scheduled tasks", "action"))).toBe(
      "clock",
    );
    expect(
      commandPaletteItemIcon(item("continueElsewhere", "Continue on another machine", "action")),
    ).toBe("arrow.left.arrow.right");
    expect(commandPaletteItemIcon(item("moveWorkspace", "Move to project…", "action"))).toBe(
      "folder",
    );
    expect(commandPaletteItemIcon(item("triage", "Triage an issue", "action"))).toBe(
      "wrench.and.screwdriver",
    );
  });

  it("keeps the other icons and the fallback", () => {
    expect(commandPaletteItemIcon(item("newTask", "New task", "action"))).toBe("square.and.pencil");
    expect(commandPaletteItemIcon(item("settings", "Settings", "action"))).toBe("gearshape");
    expect(commandPaletteItemIcon(item("terminal", "Terminal", "action"))).toBe("terminal");
    expect(commandPaletteItemIcon(item("settings", "A thread", "thread"))).toBe("text.bubble");
    expect(commandPaletteItemIcon(item("unknown", "Unknown", "action"))).toBe("ellipsis");
  });
});

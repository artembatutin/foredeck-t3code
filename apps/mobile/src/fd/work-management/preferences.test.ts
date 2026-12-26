/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const stored = vi.hoisted(() => ({ value: null as string | null }));
vi.mock("expo-secure-store", () => ({
  getItem: () => stored.value,
  setItem: (_: string, value: string) => {
    stored.value = value;
  },
}));
import { loadWorkListPreferences, saveWorkListPreferences } from "./preferences";

describe("the mobile Work list's preferences", () => {
  beforeEach(() => {
    stored.value = null;
  });

  it("reads no assignee filter when nothing is stored", () => {
    expect(loadWorkListPreferences()).toEqual({ assignedToMe: false });
  });

  it("keeps a stored assignee filter, ignoring a view an older version stored", () => {
    stored.value = JSON.stringify({ view: "ready", assignedToMe: true });
    expect(loadWorkListPreferences()).toEqual({ assignedToMe: true });
    saveWorkListPreferences(loadWorkListPreferences());
    expect(JSON.parse(stored.value)).toEqual({ assignedToMe: true });
  });
});

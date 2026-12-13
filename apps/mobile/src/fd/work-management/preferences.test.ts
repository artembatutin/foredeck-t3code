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

  it("opens on All when no view is stored", () => {
    expect(loadWorkListPreferences()).toEqual({ view: "all", assignedToMe: false });
  });

  it("keeps a stored view", () => {
    saveWorkListPreferences({ view: "ready", assignedToMe: true });
    expect(loadWorkListPreferences()).toEqual({ view: "ready", assignedToMe: true });
  });
});

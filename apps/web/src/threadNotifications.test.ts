import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const SOUND_SECONDS = 0.6;

const audio = { currentTime: 0, started: 0 };

class FakeAudioContext {
  state = "running";
  destination = {};
  get currentTime() {
    return audio.currentTime;
  }
  resume() {
    return Promise.resolve();
  }
  decodeAudioData() {
    return Promise.resolve({ duration: SOUND_SECONDS });
  }
  createBufferSource() {
    return {
      buffer: null,
      connect() {},
      start() {
        audio.started += 1;
      },
    };
  }
}

async function loadUnlocked() {
  const notifications = await import("./threadNotifications");
  notifications.unlockNotificationAudio();
  return notifications;
}

beforeEach(() => {
  vi.resetModules();
  audio.currentTime = 0;
  audio.started = 0;
  vi.stubGlobal("AudioContext", FakeAudioContext);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ arrayBuffer: async () => new ArrayBuffer(0) })),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("playNotificationSound", () => {
  it("preloads both sounds on unlock and reuses them for playback", async () => {
    const { unlockNotificationAudio, playNotificationSound } = await loadUnlocked();
    expect(fetch).toHaveBeenCalledTimes(2);
    unlockNotificationAudio();
    await playNotificationSound("completion", () => true);
    await playNotificationSound("input", () => true);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(audio.started).toBe(2);
  });
});

describe("systemAlertsBlocked", () => {
  const allowed = { supported: true, secureContext: true, permission: "granted" } as const;
  const browsers = [
    allowed,
    { ...allowed, permission: "denied" },
    { ...allowed, permission: "default" },
    { supported: false, secureContext: true, permission: undefined },
    { ...allowed, secureContext: false },
  ] as const;

  it.each(["notifications", "notifications-and-sound"] as const)(
    "blocks %s unless the browser grants permission",
    async (mode) => {
      const { systemAlertsBlocked } = await import("./threadNotifications");
      expect(systemAlertsBlocked(mode, { ...allowed, permission: "denied" })).toBe(true);
      expect(systemAlertsBlocked(mode, { ...allowed, permission: "default" })).toBe(true);
      expect(
        systemAlertsBlocked(mode, { supported: false, secureContext: true, permission: undefined }),
      ).toBe(true);
      expect(systemAlertsBlocked(mode, { ...allowed, secureContext: false })).toBe(true);
      expect(systemAlertsBlocked(mode, allowed)).toBe(false);
    },
  );

  it.each(["off", "sound"] as const)("never blocks %s", async (mode) => {
    const { systemAlertsBlocked } = await import("./threadNotifications");
    for (const browser of browsers) expect(systemAlertsBlocked(mode, browser)).toBe(false);
  });
});

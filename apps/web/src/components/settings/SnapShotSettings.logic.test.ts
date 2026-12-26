import { expect, it } from "vite-plus/test";
import type { DesktopSnapShotState } from "@t3tools/contracts/ipc";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";

import {
  snapShotStatus,
  snapShotShortcutStatusLine,
  snapShotSetupButtonLabel,
  snapShotSetupComplete,
} from "./SnapShotSettings.logic";

it("hides macOS setup only while permissions and the shortcut are all in place", () => {
  const ready: DesktopSnapShotState = {
    mode: "direct",
    shortcut: DEFAULT_CLIENT_SETTINGS.snapShotShortcut,
    shortcutRegistered: true,
    shortcutMessage: null,
    message: null,
    macPermissions: { screenRecording: true, accessibility: true },
  };
  expect(snapShotSetupComplete(ready, true)).toBe(true);
  expect(snapShotSetupComplete({ ...ready, macPermissions: undefined }, true)).toBe(false);
  expect(snapShotSetupComplete({ ...ready, shortcutRegistered: false }, true)).toBe(false);
  const revoked = {
    ...ready,
    macPermissions: { screenRecording: true, accessibility: false },
    message: "Allow Accessibility in System Settings, then restart T3 Code.",
  };
  expect(snapShotSetupComplete(revoked, true)).toBe(false);
  expect(snapShotStatus(revoked, true)).toBe("Capture needs attention");
  expect(snapShotSetupButtonLabel(revoked)).toBe("Continue setup");
  expect(snapShotSetupComplete({ ...revoked, message: null }, false)).toBe(true);
  expect(
    snapShotSetupComplete(
      { ...ready, windows: true, macPermissions: undefined, shortcutRegistered: false },
      true,
    ),
  ).toBe(true);
});

const availableCheck = {
  status: "checked",
  availability: { available: true, message: null },
} as const;

it("falls back for an unchanged shortcut the desktop answers available for", () => {
  expect(
    snapShotShortcutStatusLine({
      recording: false,
      shortcutChanged: false,
      conflict: null,
      recorderError: null,
      check: availableCheck,
      fallback: "Shortcut saved.",
    }),
  ).toEqual({ kind: "fallback", status: "Shortcut saved." });
});

it("falls back for an unchanged shortcut a check refused", () => {
  expect(
    snapShotShortcutStatusLine({
      recording: false,
      shortcutChanged: false,
      conflict: null,
      recorderError: null,
      check: { status: "checked", availability: { available: false, message: "Taken." } },
      fallback: null,
    }),
  ).toEqual({ kind: "fallback", status: null });
});

it("says to press the shortcut while recording", () => {
  expect(
    snapShotShortcutStatusLine({
      recording: true,
      shortcutChanged: false,
      conflict: null,
      recorderError: null,
      check: { status: "idle", availability: null },
      fallback: "Shortcut saved.",
    }),
  ).toEqual({ kind: "recording" });
});

it("is ready to save a changed shortcut the desktop answers available for", () => {
  expect(
    snapShotShortcutStatusLine({
      recording: false,
      shortcutChanged: true,
      conflict: null,
      recorderError: null,
      check: availableCheck,
      fallback: "Shortcut saved.",
    }),
  ).toEqual({ kind: "ready" });
});

it("is checking a changed shortcut while its check runs", () => {
  expect(
    snapShotShortcutStatusLine({
      recording: false,
      shortcutChanged: true,
      conflict: null,
      recorderError: null,
      check: { status: "checking", availability: null },
      fallback: "Shortcut saved.",
    }),
  ).toEqual({ kind: "checking" });
});

it("shows a changed shortcut's conflict and its check's refusal", () => {
  expect(
    snapShotShortcutStatusLine({
      recording: false,
      shortcutChanged: true,
      conflict: "chat.new",
      recorderError: null,
      check: availableCheck,
      fallback: null,
    }),
  ).toEqual({ kind: "conflict", conflict: "chat.new" });
  expect(
    snapShotShortcutStatusLine({
      recording: false,
      shortcutChanged: true,
      conflict: null,
      recorderError: null,
      check: { status: "checked", availability: { available: false, message: "Taken." } },
      fallback: null,
    }),
  ).toEqual({ kind: "refused", message: "Taken." });
});

it("shows a recorder error for an unchanged shortcut", () => {
  expect(
    snapShotShortcutStatusLine({
      recording: false,
      shortcutChanged: false,
      conflict: null,
      recorderError: "Could not start shortcut recording.",
      check: {
        status: "checked",
        availability: { available: false, message: "Could not start shortcut recording." },
      },
      fallback: "Shortcut saved.",
    }),
  ).toEqual({ kind: "refused", message: "Could not start shortcut recording." });
});

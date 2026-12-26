/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { expect, it } from "@effect/vitest";
import { PreviewSessionLookupError } from "@t3tools/contracts/preview";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type { MenuAction } from "@react-native-menu/menu";
import { vi } from "vite-plus/test";

import {
  browserTabMenuActionsFor,
  browserTabViewportActions,
  browserTabViewportSettingFor,
  reportBrowserTabFailure,
} from "./BrowserTabMenu";

const { alert } = vi.hoisted(() => ({ alert: vi.fn() }));

vi.mock("../../components/ui/Dialog", () => ({ alert }));
vi.mock("../../components/ui/ControlPill", () => ({ ControlPill: () => null }));
vi.mock("../../components/ui/Menu", () => ({ Menu: () => null }));
vi.mock("../../state/entities", () => ({ useEnvironmentPreviewTunnelOff: () => false }));
vi.mock("../../state/preview", () => ({ previewEnvironment: {} }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => undefined }));
vi.mock("./useOpenLocalPreview", () => ({ useOpenLocalPreview: () => undefined }));

it("alerts a failed browser tab request with its title and the error's message alone", () => {
  alert.mockReset();
  reportBrowserTabFailure(
    "Could not change this browser tab",
    AsyncResult.failure(
      Cause.fail(new PreviewSessionLookupError({ threadId: "thread-1", tabId: "tab-1" })),
    ),
  );
  expect(alert).toHaveBeenCalledExactlyOnceWith(
    "Could not change this browser tab",
    "Unknown preview session: thread=thread-1, tab=tab-1",
  );
  expect(alert.mock.calls[0]?.[1]).not.toContain("PreviewSessionLookupError");
});

it("alerts nothing for an interrupted browser tab request", () => {
  alert.mockReset();
  reportBrowserTabFailure(
    "Could not close this browser tab",
    AsyncResult.failure(Cause.interrupt()),
  );
  expect(alert).not.toHaveBeenCalled();
});

it("alerts nothing for a browser tab request that succeeds", () => {
  alert.mockReset();
  reportBrowserTabFailure("Could not change the viewport", AsyncResult.success(undefined));
  expect(alert).not.toHaveBeenCalled();
});

const localActions: MenuAction[] = [
  { id: "open-on-device", title: "Open on this device" },
  { id: "paste", title: "Paste" },
  { id: "release-control", title: "Release control" },
];
const operateActions: MenuAction[] = [
  { id: "hard-reload", title: "Hard reload" },
  {
    id: "appearance",
    title: "Appearance",
    subactions: [{ id: "appearance:dark", title: "Dark", state: "on" }],
  },
  {
    id: "zoom",
    title: "Zoom",
    subactions: [
      { id: "zoom:in", title: "Zoom in", attributes: { disabled: false } },
      { id: "zoom:reset", title: "Actual size", attributes: { disabled: true } },
    ],
  },
  { id: "viewport", title: "Viewport", subactions: [{ id: "viewport:fill", title: "Fit" }] },
  {
    id: "site-data",
    title: "Site data",
    subactions: [
      { id: "clear:cookies", title: "Clear cookies", attributes: { destructive: true } },
    ],
  },
  { id: "close", title: "Close tab", attributes: { destructive: true } },
];
const isGreyed = (action: MenuAction): boolean =>
  action.attributes?.disabled === true && (action.subactions ?? []).every(isGreyed);

it("greys every row that changes the tab, and its subrows, without the operate permission", () => {
  const actions = browserTabMenuActionsFor([...localActions, ...operateActions], false);
  const byId = new Map(actions.map((action) => [action.id, action]));
  for (const id of ["hard-reload", "appearance", "zoom", "viewport", "site-data", "close"]) {
    expect(isGreyed(byId.get(id)!), id).toBe(true);
  }
  expect(byId.get("site-data")?.subactions?.[0]?.attributes?.destructive).toBe(true);
  expect(byId.get("appearance")?.subactions?.[0]?.state).toBe("on");
  expect(actions.slice(0, localActions.length)).toStrictEqual(localActions);
});

it("keeps every row as given with the operate permission", () => {
  const given = [...localActions, ...operateActions];
  expect(browserTabMenuActionsFor(given, true)).toStrictEqual(given);
});

const checkedIds = (rows: readonly MenuAction[]) =>
  rows.filter((row) => row.state === "on").map((row) => row.id);
const listedViewportIds = [
  "viewport:fill",
  "viewport:preset:iphone-se",
  "viewport:preset:ipad-mini",
];

// The shared presets have no Desktop category, so the menu lists three rows, not four.
it("lists Fit to screen and one preset per category, checking only the tab's own row", () => {
  const fill = browserTabViewportActions({ _tag: "fill" });
  expect(fill.map((row) => row.id)).toStrictEqual(listedViewportIds);
  expect(checkedIds(fill)).toStrictEqual(["viewport:fill"]);
  expect(checkedIds(browserTabViewportActions(undefined))).toStrictEqual(["viewport:fill"]);

  const tablet = browserTabViewportActions({
    _tag: "preset",
    presetId: "ipad-mini",
    width: 768,
    height: 1024,
  });
  expect(tablet.map((row) => row.id)).toStrictEqual(listedViewportIds);
  expect(checkedIds(tablet)).toStrictEqual(["viewport:preset:ipad-mini"]);
});

it("adds a checked first row naming a preset the menu does not list, with the tab's size", () => {
  const rows = browserTabViewportActions({
    _tag: "preset",
    presetId: "pixel-7",
    width: 915,
    height: 412,
  });
  expect(rows).toHaveLength(listedViewportIds.length + 1);
  expect(rows[0]).toMatchObject({ title: "Pixel 7 (915 × 412)", state: "on" });
  expect(checkedIds(rows)).toStrictEqual([rows[0]?.id]);
  expect(rows.slice(1).map((row) => row.id)).toStrictEqual(listedViewportIds);
});

it("adds a checked first row reading Custom with the width and height of a freeform viewport", () => {
  const rows = browserTabViewportActions({ _tag: "freeform", width: 1280, height: 720 });
  expect(rows).toHaveLength(listedViewportIds.length + 1);
  expect(rows[0]).toMatchObject({ title: "Custom (1280 × 720)", state: "on" });
  expect(checkedIds(rows)).toStrictEqual([rows[0]?.id]);
});

it("reads Custom for a stored preset id the presets no longer have", () => {
  const rows = browserTabViewportActions({
    _tag: "preset",
    presetId: "pixel-8",
    width: 412,
    height: 915,
  });
  expect(rows).toHaveLength(listedViewportIds.length + 1);
  expect(rows[0]).toMatchObject({ title: "Custom (412 × 915)", state: "on" });
});

it("sends no viewport for the extra row and the tab's preset for a listed row", () => {
  const [current] = browserTabViewportActions({ _tag: "freeform", width: 1280, height: 720 });
  expect(listedViewportIds).not.toContain(current?.id);
  expect(browserTabViewportSettingFor(current?.id ?? "")).toBeUndefined();
  expect(browserTabViewportSettingFor("viewport:preset:iphone-se")).toStrictEqual({
    _tag: "preset",
    presetId: "iphone-se",
    width: 375,
    height: 667,
  });
});

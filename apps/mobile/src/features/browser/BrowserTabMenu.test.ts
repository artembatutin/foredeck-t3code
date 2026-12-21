import { expect, it } from "@effect/vitest";
import { PreviewSessionLookupError } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import type { MenuAction } from "@react-native-menu/menu";
import { vi } from "vite-plus/test";

import { browserTabMenuActionsFor, reportBrowserTabFailure } from "./BrowserTabMenu";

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

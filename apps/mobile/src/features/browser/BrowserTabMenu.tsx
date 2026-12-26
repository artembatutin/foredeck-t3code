import * as Dialog from "../../components/ui/Dialog";
import { useAtomValue } from "@effect/atom-react";
import type { MenuAction } from "@react-native-menu/menu";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_PREVIEW_ZOOM_FACTOR,
  FILL_PREVIEW_VIEWPORT,
  type PreviewAdjustInput,
  type PreviewSessionSnapshot,
  type PreviewViewportSetting,
} from "@t3tools/contracts/preview";
import { PREVIEW_VIEWPORT_PRESETS } from "@t3tools/shared/previewViewport";
import {
  isAtomCommandInterrupted,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { mSource, msg, useGT, useMessages } from "gt-react-native";

import { ControlPill } from "../../components/ui/ControlPill";
import { Menu } from "../../components/ui/Menu";
import type { MessageResolver } from "../../i18n/messages";
import { useEnvironmentPreviewTunnelOff } from "../../state/entities";
import { previewEnvironment } from "../../state/preview";
import { formatEnvironmentQueryError } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { browserTabUrl, loopbackUrlForDevice } from "./browserTabs";
import { browserTabZoomSteps } from "./browserTabZoom";
import { useOpenLocalPreview } from "./useOpenLocalPreview";

const APPEARANCES = [
  {
    id: "system",
    title: msg({ context: "appearance option, follow the system theme" })`System`,
  },
  { id: "light", title: msg({ context: "appearance option" })`Light` },
  { id: "dark", title: msg({ context: "appearance option" })`Dark` },
] as const;

const VIEWPORTS = [
  { id: "fill", title: msg("Fit to screen"), setting: FILL_PREVIEW_VIEWPORT },
  ...(["Phone", "Tablet", "Desktop"] as const).flatMap((category) => {
    const preset = PREVIEW_VIEWPORT_PRESETS.find((candidate) => candidate.category === category);
    if (!preset) return [];
    const setting: PreviewViewportSetting = {
      _tag: "preset",
      presetId: preset.id,
      width: preset.width,
      height: preset.height,
    };
    const title =
      category === "Phone"
        ? msg`Phone (${{ device: preset.label }})`
        : category === "Tablet"
          ? msg`Tablet (${{ device: preset.label }})`
          : msg`Desktop (${{ device: preset.label }})`;
    return [{ id: `preset:${preset.id}`, title, setting }];
  }),
];

const CURRENT_VIEWPORT_ACTION_ID = "viewport:current";

export function browserTabViewportSettingFor(id: string): PreviewViewportSetting | undefined {
  return VIEWPORTS.find((candidate) => `viewport:${candidate.id}` === id)?.setting;
}

// A size the listed rows do not cover gets its own checked row, which sends nothing.
export function browserTabViewportActions(
  viewport: PreviewViewportSetting | undefined,
  resolveMessage: MessageResolver = mSource,
): MenuAction[] {
  const viewportId =
    viewport === undefined || viewport._tag === "fill"
      ? "fill"
      : viewport._tag === "preset"
        ? `preset:${viewport.presetId}`
        : "custom";
  const listed = VIEWPORTS.some((option) => option.id === viewportId);
  const rows: MenuAction[] = VIEWPORTS.map((option) => ({
    id: `viewport:${option.id}`,
    title: resolveMessage(option.title),
    state: option.id === viewportId ? "on" : "off",
  }));
  if (listed || viewport === undefined || viewport._tag === "fill") return rows;
  const width = String(viewport.width);
  const height = String(viewport.height);
  const preset =
    viewport._tag === "preset"
      ? PREVIEW_VIEWPORT_PRESETS.find((candidate) => candidate.id === viewport.presetId)
      : undefined;
  const title = preset
    ? resolveMessage(
        msg({
          context: "browser viewport row, a device name and its width and height in pixels",
        })`${{ device: preset.label }} (${{ width }} × ${{ height }})`,
      )
    : resolveMessage(
        msg({
          context: "browser viewport row, a custom width and height in pixels",
        })`Custom (${{ width }} × ${{ height }})`,
      );
  return [{ id: CURRENT_VIEWPORT_ACTION_ID, title, state: "on" }, ...rows];
}

export function reportBrowserTabFailure(
  title: string,
  result: AtomCommandResult<unknown, unknown>,
  resolveMessage?: MessageResolver,
) {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
  Dialog.alert(title, formatEnvironmentQueryError(result.cause, resolveMessage));
}

const LOCAL_ACTION_IDS = new Set(["open-on-device", "paste", "release-control"]);

const disableAction = (action: MenuAction): MenuAction => ({
  ...action,
  attributes: { ...action.attributes, disabled: true },
  ...(action.subactions && { subactions: action.subactions.map(disableAction) }),
});

// iOS ignores `disabled` on a submenu, so its rows are greyed one by one.
export function browserTabMenuActionsFor(
  actions: readonly MenuAction[],
  canOperate: boolean,
): MenuAction[] {
  return actions.map((action) =>
    canOperate || LOCAL_ACTION_IDS.has(action.id ?? "") ? action : disableAction(action),
  );
}

export function BrowserTabMenu({
  environmentId,
  tab,
  streaming,
  onPaste,
  onReleaseControl,
}: {
  readonly environmentId: EnvironmentId;
  readonly tab: PreviewSessionSnapshot;
  readonly streaming: boolean;
  readonly onPaste?: () => void;
  readonly onReleaseControl?: () => void;
}) {
  const openLocalPreview = useOpenLocalPreview();
  const tunnelOff = useEnvironmentPreviewTunnelOff(environmentId);
  const adjust = useAtomCommand(previewEnvironment.adjust, "browser tab change");
  const resize = useAtomCommand(previewEnvironment.resize, "browser viewport change");
  const close = useAtomCommand(previewEnvironment.close, "browser tab close");
  const canOperate = useAtomValue(previewEnvironment.close.permissionAtom(environmentId));
  const gt = useGT();
  const resolveMessage = useMessages();
  const target = { threadId: tab.threadId as PreviewAdjustInput["threadId"], tabId: tab.tabId };
  const colorScheme = tab.colorScheme ?? "system";
  const zoomFactor = tab.zoomFactor ?? DEFAULT_PREVIEW_ZOOM_FACTOR;
  const zoom = browserTabZoomSteps(zoomFactor);

  const closeAction: MenuAction = {
    id: "close",
    title: gt`Close tab`,
    image: "xmark",
    attributes: { destructive: true },
  };
  const deviceUrl = tunnelOff ? null : loopbackUrlForDevice(browserTabUrl(tab));
  // The device preview has its own webview and tunnel, so it doesn't wait for the stream.
  const openOnDevice: MenuAction[] = deviceUrl
    ? [{ id: "open-on-device", title: gt`Open on this device`, image: "iphone" }]
    : [];
  const actions: MenuAction[] = [
    ...openOnDevice,
    ...(onPaste
      ? [{ id: "paste", title: gt({ context: "verb" })`Paste`, image: "doc.on.clipboard" }]
      : []),
    ...(onReleaseControl
      ? [{ id: "release-control", title: gt`Release control`, image: "hand.raised" }]
      : []),
    { id: "hard-reload", title: gt`Hard reload`, image: "arrow.clockwise.circle" },
    {
      id: "appearance",
      title: gt`Appearance`,
      image: "circle.lefthalf.filled",
      subactions: APPEARANCES.map((option) => ({
        id: `appearance:${option.id}`,
        title: resolveMessage(option.title),
        state: option.id === colorScheme ? "on" : "off",
      })),
    },
    {
      id: "zoom",
      title: gt`Zoom (${{ percent: Math.round(zoomFactor * 100) }}%)`,
      image: "plus.magnifyingglass",
      subactions: [
        {
          id: "zoom:in",
          title: gt`Zoom in`,
          image: "plus.magnifyingglass",
          attributes: { disabled: zoom.zoomIn === null },
        },
        {
          id: "zoom:out",
          title: gt`Zoom out`,
          image: "minus.magnifyingglass",
          attributes: { disabled: zoom.zoomOut === null },
        },
        {
          id: "zoom:reset",
          title: gt`Actual size`,
          image: "1.magnifyingglass",
          attributes: { disabled: !zoom.canReset },
        },
      ],
    },
    {
      id: "viewport",
      title: gt`Viewport`,
      image: "rectangle.and.arrow.up.right.and.arrow.down.left",
      subactions: browserTabViewportActions(tab.viewport, resolveMessage),
    },
    {
      id: "site-data",
      title: gt`Site data`,
      image: "trash",
      subactions: [
        { id: "clear:cookies", title: gt`Clear cookies`, attributes: { destructive: true } },
        { id: "clear:cache", title: gt`Clear cache`, attributes: { destructive: true } },
      ],
    },
    closeAction,
  ];

  const run = async (change: Omit<PreviewAdjustInput, "threadId" | "tabId">) => {
    const result = await adjust({ environmentId, input: { ...target, ...change } });
    reportBrowserTabFailure(
      resolveMessage(msg("Could not change this browser tab")),
      result,
      resolveMessage,
    );
  };

  const onAction = (id: string) => {
    if (!canOperate && !LOCAL_ACTION_IDS.has(id)) return;
    if (id === "close") {
      void close({ environmentId, input: target }).then((result) =>
        reportBrowserTabFailure(
          resolveMessage(msg("Could not close this browser tab")),
          result,
          resolveMessage,
        ),
      );
      return;
    }
    if (id === "open-on-device" && deviceUrl) {
      return openLocalPreview({ environmentId, threadId: tab.threadId }, deviceUrl);
    }
    if (id === "paste") return onPaste?.();
    if (id === "release-control") return onReleaseControl?.();
    if (id === "hard-reload") return void run({ hardReload: true });
    if (id === "zoom:in") return void (zoom.zoomIn && run({ zoomFactor: zoom.zoomIn }));
    if (id === "zoom:out") return void (zoom.zoomOut && run({ zoomFactor: zoom.zoomOut }));
    if (id === "zoom:reset") {
      return void (zoom.canReset && run({ zoomFactor: DEFAULT_PREVIEW_ZOOM_FACTOR }));
    }
    if (id === "clear:cookies") return void run({ clear: "cookies" });
    if (id === "clear:cache") return void run({ clear: "cache" });
    if (id.startsWith("appearance:")) {
      const option = APPEARANCES.find((candidate) => `appearance:${candidate.id}` === id);
      if (option) void run({ colorScheme: option.id });
      return;
    }
    if (id.startsWith("viewport:")) {
      const viewport = browserTabViewportSettingFor(id);
      if (!viewport) return;
      void resize({ environmentId, input: { ...target, viewport } }).then((result) =>
        reportBrowserTabFailure(
          resolveMessage(msg("Could not change the viewport")),
          result,
          resolveMessage,
        ),
      );
    }
  };

  return (
    <Menu
      // Remount when streaming changes, so an open menu never keeps offering
      // the other state's actions.
      key={streaming ? "streaming" : "idle"}
      accessible
      accessibilityLabel={gt`Browser tab options`}
      accessibilityRole="button"
      actions={browserTabMenuActionsFor(
        streaming ? actions : [...openOnDevice, closeAction],
        canOperate,
      )}
      onPressAction={({ nativeEvent }) => onAction(nativeEvent.event)}
    >
      <ControlPill icon="ellipsis" accessibilityLabel={gt`Browser tab options`} />
    </Menu>
  );
}

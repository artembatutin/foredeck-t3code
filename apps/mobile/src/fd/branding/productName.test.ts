import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

const SRC = NodePath.resolve(import.meta.dirname, "../..");

const FILES_THAT_NAME_THE_APP = [
  "features/settings/SettingsVoiceRouteScreen.tsx",
  "lib/authClientMetadata.ts",
  "features/threads/ThreadNavigationSidebar.tsx",
  "features/layout/workspace/ListSearchToolbar.android.tsx",
  "features/threads/ThreadQueueControl.tsx",
  "state/use-thread-composer-state.ts",
  "features/voice-input/voiceDestination.ts",
  "features/browser/LocalPreviewRouteScreen.tsx",
  "features/usage/UsageAccessCard.tsx",
  "features/settings/OutdatedServerUpdateSection.tsx",
  "features/settings/SettingsEnvironmentDetailRouteScreen.tsx",
  "features/settings/SettingsScheduledTasksRouteScreen.tsx",
  "features/settings/components/DatabaseStorageNotice.tsx",
  "features/wrapped/WrappedRouteScreen.tsx",
  "features/read-aloud/playback.ts",
  "features/settings/VoiceModelSection.tsx",
  "features/threads/McpAppWebView.tsx",
];

describe("phone app product name", () => {
  it.each(FILES_THAT_NAME_THE_APP)("%s names the app Foredeck, not T3 Code", (file) => {
    const source = NodeFS.readFileSync(NodePath.join(SRC, file), "utf8");
    expect(source).not.toContain("T3 Code");
    expect(source).toContain("FOREDECK_PRODUCT_NAME");
  });
});

// @effect-diagnostics nodeBuiltinImport:off - a plain test that reads a few source files.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

const SRC = NodePath.resolve(import.meta.dirname, "../..");
const BOOT_ERROR = "lib/bootError.ts";
const MULTIPLE_ACCOUNTS_NOTE = "components/settings/MultipleAccountsNote.tsx";
const WORKFLOW_RUNS_VIEW = "components/workflows/WorkflowRunsView.tsx";
const CONNECT_AGENT_SURFACE = "components/auth/ConnectAgentSurface.tsx";
const LINKED_ENVIRONMENTS_SETTINGS = "components/settings/LinkedEnvironmentsSettings.tsx";
const WELCOME_PAGE = "components/onboarding/WelcomePage.tsx";
const SETTINGS_PANELS = "components/settings/SettingsPanels.tsx";
const STANDALONE_PAGE = "components/ui/standalone-page.tsx";
const SNAPSHOT_SETUP_DIALOG = "components/settings/SnapShotSetupDialog.tsx";
const LABS_SETTINGS_PANEL = "components/settings/LabsSettingsPanel.tsx";

const FILES_THAT_NAME_THE_APP = [
  BOOT_ERROR,
  "components/sidebar/SidebarHostPressureWarning.tsx",
  "components/chat/ThreadDetailsMachineLoad.tsx",
  "components/chat/turnDetailAnnouncement.ts",
  "components/settings/DatabaseStorageNotice.tsx",
  MULTIPLE_ACCOUNTS_NOTE,
  "components/settings/LocalEnvironmentSetting.tsx",
  "components/settings/providerStatus.ts",
  "components/sidebar/SidebarFolderDrop.tsx",
  "components/RightPanelTabs.tsx",
  "components/EnvironmentContextChip.tsx",
  "components/settings/settingsSearch.ts",
  "components/settings/SettingsPanels.logic.ts",
  "components/settings/IntegrationsSettings.tsx",
  "components/ChatView.tsx",
  "components/pullRequest/PullRequestsPage.tsx",
  "components/chat/RightPanelSurfaceContent.tsx",
  "components/usage/UsageAccessDialog.tsx",
  "components/usage/UsageAccessReads.tsx",
  "components/desktop/SshPasswordPromptDialog.tsx",
  "components/settings/ConnectionsSettings.tsx",
  "components/desktopUpdate.logic.ts",
  "components/sidebar/UpdateEverythingDialog.tsx",
  "components/sidebar/updateEverything.logic.ts",
  "components/sidebar/updateEverythingRun.tsx",
  "components/ServerUpdateAction.tsx",
  "versionSkew.ts",
  "components/settings/CliCommandSettingsRow.tsx",
  "components/settings/SecretsSettings.tsx",
  "components/settings/KeybindingsSettings.tsx",
  "desktopAppActivation.ts",
  "components/promptLinks/NewThreadLinkView.tsx",
  "components/promptLinks/linkedPrompt.ts",
  "hooks/useStartTriage.ts",
  "hooks/useOpenLocalWorkspace.ts",
  "components/onboarding/FirstRunGate.tsx",
  "components/preview/PreviewPanel.tsx",
  "components/preview/PreviewView.tsx",
  "shortcuts/chatRouteCommands.ts",
  "components/settings/ScheduledTasksSettings.tsx",
  "components/settings/scopedSettings.ts",
  "components/settings/BrowserImportWizard.tsx",
  "components/settings/CaptureShortcutConfig.tsx",
  "components/HostedEmptyState.tsx",
  "components/settings/ThemeImportDialog.tsx",
  "connection/platform.ts",
  "components/settings/SnapShotSettings.tsx",
  STANDALONE_PAGE,
];

const read = (file: string) => NodeFS.readFileSync(NodePath.join(SRC, file), "utf8");

describe("web app product name", () => {
  it.each(FILES_THAT_NAME_THE_APP)(
    "%s names the app from FOREDECK_PRODUCT_NAME or APP_BASE_NAME, not T3 Code",
    (file) => {
      const source = read(file);
      expect(source).not.toContain("T3 Code");
      expect(source).toMatch(/FOREDECK_PRODUCT_NAME|APP_BASE_NAME/);
    },
  );

  it("does not send a failed start to the upstream download page or repository", () => {
    const source = read(BOOT_ERROR);
    expect(source).not.toContain("t3.codes/download");
    expect(source).not.toContain("pingdotgg/t3code");
  });

  it("does not send the multiple accounts note to the upstream repository", () => {
    expect(read(MULTIPLE_ACCOUNTS_NOTE)).not.toContain("pingdotgg/t3code");
  });

  it("does not send the empty Workflows page to the upstream guide", () => {
    expect(read(WORKFLOW_RUNS_VIEW)).not.toContain("pingdotgg/t3code");
  });

  it("does not send an agent sign-in to the removed Use T3 Code in another app dialog", () => {
    const source = read(CONNECT_AGENT_SURFACE);
    expect(source).not.toContain("in another app");
    expect(source).toContain("Sharing & access");
  });

  it("names Foredeck in the empty Linked environments row but keeps the link session's server name", () => {
    const source = read(LINKED_ENVIRONMENTS_SETTINGS);
    expect(source).not.toContain("running T3 Code");
    expect(source).toContain("APP_BASE_NAME");
    expect(source).toContain('Revoke "T3 Code · …"');
  });

  it("names Foredeck in the welcome page's Bring in your projects row", () => {
    const source = read(WELCOME_PAGE);
    expect(source).not.toContain("T3 Code can read");
    expect(source).toContain("<Var>{APP_BASE_NAME}</Var> can read your");
  });

  it("names Foredeck in the About Open source licenses row", () => {
    const source = read(SETTINGS_PANELS);
    expect(source).not.toContain("used by T3 Code");
    expect(source).toContain("optional tools used by ${{ product: APP_BASE_NAME }}.");
  });

  it("heads the pairing, agent sign-in and error pages with the product name, not the word Code", () => {
    expect(read(STANDALONE_PAGE)).not.toContain(">Code<");
  });

  it("names Foredeck in the capture setup's access step but keeps the GNOME extension's name", () => {
    const source = read(SNAPSHOT_SETUP_DIALOG);
    expect(source).not.toContain("T3 Code's capture helper");
    expect(source).not.toContain("Included with T3 Code");
    expect(source).toContain("APP_BASE_NAME");
    expect(source).toContain("T3 Code SnapShots");
  });

  it("names Foredeck at the end of the Labs Simlock row", () => {
    const source = read(LABS_SETTINGS_PANEL);
    expect(source).not.toContain("T3 Code never installs");
    expect(source).toContain("APP_BASE_NAME");
  });
});

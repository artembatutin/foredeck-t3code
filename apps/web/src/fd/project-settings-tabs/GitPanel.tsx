import { useGT } from "gt-react";

import { BranchNamingSettings } from "../../components/settings/BranchNamingSettings";
import {
  ProjectDefaultsSettings,
  WorktreeSubmodulesRow,
} from "../../components/settings/ProjectDefaultsSettings";
import { ProjectWorktreeLayoutSettings } from "../../components/settings/ProjectWorktreeLayoutSettings";
import { SettingsSection } from "../../components/settings/settingsLayout";
import { SourceControlWritingSettingsSection } from "../../components/settings/SourceControlWritingSettings";
import { WorktreeCleanupSection } from "../../components/settings/StorageSettings";
import { StartFromRemoteRow } from "../../components/settings/WorktreesSettings";
import type { SidebarProjectGroupMember } from "../../sidebarProjectGrouping";
import { ProtectedBranchesRow } from "../branch-hygiene";

/** This project's checkouts, branches, worktrees, commits and pull requests. */
export function ProjectGitPanel({
  members,
}: {
  readonly members: ReadonlyArray<SidebarProjectGroupMember>;
}) {
  const gt = useGT();
  return (
    <>
      <ProjectDefaultsSettings category="source-control" />
      <SourceControlWritingSettingsSection />
      <SettingsSection id="worktree-branches" title={gt`Branches`}>
        <BranchNamingSettings />
        <ProtectedBranchesRow />
      </SettingsSection>
      <SettingsSection id="worktree-creation" title={gt`Worktrees`}>
        <StartFromRemoteRow />
        <WorktreeSubmodulesRow />
      </SettingsSection>
      <WorktreeCleanupSection />
      <ProjectWorktreeLayoutSettings members={members} />
    </>
  );
}

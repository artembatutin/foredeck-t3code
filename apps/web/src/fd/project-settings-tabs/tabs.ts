export const PROJECT_SETTINGS_TABS = [
  "general",
  "threads",
  "git",
  "review",
  "work",
  "factory",
] as const;
export type ProjectSettingsTab = (typeof PROJECT_SETTINGS_TABS)[number];

/** Where each linked section lives; every `factory` block is on the Factory tab. */
const SECTION_TABS: Readonly<Record<string, ProjectSettingsTab>> = {
  "project-overview": "general",
  "project-repositories": "general",
  "project-checkouts": "general",
  "project-defaults": "threads",
  "default-model": "threads",
  "default-permissions": "threads",
  "new-threads": "threads",
  "agent-access": "threads",
  "agent-browser-access": "threads",
  "agent-device-access": "threads",
  "auto-settle": "threads",
  "text-generation": "threads",
  "text-generation-model": "threads",
  "project-actions": "threads",
  "saved-prompts": "threads",
  "source-control-defaults": "git",
  "automatic-pull": "git",
  "worktree-creation": "git",
  "worktree-branches": "git",
  "source-control-text-generation": "git",
  "storage-worktrees": "git",
  "project-worktree-layout": "git",
  "agent-review": "review",
  "code-quality": "review",
  "work-sources": "work",
};

/** The tab holding the section a link's hash names; undefined for no hash or an unknown one. */
export function projectSettingsTabForHash(hash: string): ProjectSettingsTab | undefined {
  const id = hash.replace(/^#/, "");
  if (id === "factory" || id.startsWith("factory-")) return "factory";
  return Object.hasOwn(SECTION_TABS, id) ? SECTION_TABS[id] : undefined;
}

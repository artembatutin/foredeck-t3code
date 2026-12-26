import { useAtom } from "@effect/atom-react";
import { Tabs } from "@base-ui/react/tabs";
import { useLocation, useNavigate } from "@tanstack/react-router";
import * as Atom from "effect/reactivity/Atom";
import { msg, useGT, useMessages, type Msg } from "gt-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { SettingsPageContainer } from "../../components/settings/settingsLayout";
import { WorkspacePageContainer } from "../../components/WorkspacePageContainer";
import { cn } from "../../lib/utils";
import { CompactSettingRows } from "../setting-help";
import { PROJECT_SETTINGS_TABS, type ProjectSettingsTab, projectSettingsTabForHash } from "./tabs";

export { ProjectGitPanel } from "./GitPanel";
export { ProjectThreadsPanel } from "./ThreadsPanel";
export { projectSettingsTabForHash };

const TAB_LABELS: Readonly<Record<ProjectSettingsTab, string | Msg>> = {
  general: msg({ context: "project settings tab" })`General`,
  threads: msg({ context: "project settings tab" })`Threads`,
  git: msg({ context: "project settings tab" })`Git`,
  review: msg({ context: "project settings tab about code review" })`Review`,
  work: msg({ context: "project settings tab about Work items" })`Work`,
  factory: msg({ context: "project settings tab" })`Factory`,
};

/** The last tab opened, so picking another project keeps the settings being compared in view. */
export const lastProjectSettingsTabAtom = Atom.make<ProjectSettingsTab>("general").pipe(
  Atom.keepAlive,
);

/**
 * One project's settings, split into tabs pinned above the scrolling page. A link to a section
 * opens its tab. A tab mounts when first opened and then stays, so an unsaved edit survives a look
 * at another tab. A tab without a panel is not offered.
 */
export function ProjectSettingsTabs({
  panels,
}: {
  readonly panels: Readonly<Partial<Record<ProjectSettingsTab, ReactNode>>>;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const listRef = useRef<HTMLDivElement>(null);
  const [lastTab, setLastTab] = useAtom(lastProjectSettingsTabAtom);
  const hashTab = projectSettingsTabForHash(useLocation({ select: (location) => location.hash }));
  const offered = PROJECT_SETTINGS_TABS.filter((tab) => panels[tab] !== undefined);
  const wanted = hashTab ?? lastTab;
  const active = offered.includes(wanted) ? wanted : "general";
  const [opened, setOpened] = useState<ReadonlySet<ProjectSettingsTab>>(new Set([active]));
  if (!opened.has(active)) setOpened(new Set([...opened, active]));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a link's hash is cleared once its section is reached, and the tab it opened must stay open
  useEffect(() => {
    if (hashTab !== undefined) setLastTab(hashTab);
  }, [hashTab, setLastTab]);

  const open = (tab: ProjectSettingsTab) => {
    setLastTab(tab);
    // A link whose section never appeared would otherwise hold its own tab open.
    if (hashTab !== undefined) {
      void navigate({ hash: "", replace: true, resetScroll: false, hashScrollIntoView: false });
    }
    listRef.current
      ?.closest("[data-project-settings-tabs]")
      ?.querySelector("[data-settings-page-scroll]")
      ?.scrollTo({ top: 0 });
  };

  return (
    <Tabs.Root
      value={active}
      onValueChange={(value) => {
        const tab = offered.find((entry) => entry === value);
        if (tab !== undefined) open(tab);
      }}
      className="flex min-h-0 flex-1 flex-col"
      data-project-settings-tabs
    >
      <div className="shrink-0 border-b border-border/60">
        <WorkspacePageContainer className="py-0">
          <Tabs.List
            ref={listRef}
            aria-label={gt`Project settings`}
            className="mx-1 flex gap-1 sm:mx-2 overflow-x-auto [scrollbar-width:none]"
          >
            {offered.map((tab) => (
              <Tabs.Tab
                key={tab}
                value={tab}
                className="relative flex h-9 shrink-0 cursor-pointer items-center rounded-md px-2 text-muted-foreground text-sm outline-none transition-colors after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded-full hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-active:font-medium data-active:text-foreground data-active:after:bg-primary pointer-coarse:h-11"
              >
                {messages(TAB_LABELS[tab])}
              </Tabs.Tab>
            ))}
          </Tabs.List>
        </WorkspacePageContainer>
      </div>
      <SettingsPageContainer>
        <CompactSettingRows>
          {offered.map((tab) => (
            <Tabs.Panel
              key={tab}
              value={tab}
              keepMounted
              className={cn("flex-col gap-8 outline-none", tab === active ? "flex" : "hidden")}
            >
              {opened.has(tab) || tab === active ? panels[tab] : null}
            </Tabs.Panel>
          ))}
        </CompactSettingRows>
      </SettingsPageContainer>
    </Tabs.Root>
  );
}

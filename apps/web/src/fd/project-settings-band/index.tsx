import { createContext, use, type ReactNode } from "react";

import { WorkspacePageContainer } from "../../components/WorkspacePageContainer";
import { SettingsScopeSentence } from "../../components/settings/SettingsScopeSentence";

const PinnedScopeSentenceContext = createContext(false);

/** True inside a page whose scope sentence is already pinned above its scrolling content. */
export function useScopeSentencePinned(): boolean {
  return use(PinnedScopeSentenceContext);
}

/**
 * Pins the settings scope sentence, with its project picker, above the page so the project being
 * edited stays named while its settings scroll. Children scroll below it.
 */
export function ProjectSettingsBand({ children }: { readonly children: ReactNode }) {
  return (
    <PinnedScopeSentenceContext value>
      <div className="flex min-h-0 flex-1 flex-col">
        <div
          className="shrink-0 border-b border-border/60 has-[+[data-project-settings-tabs]]:border-b-0"
          data-project-settings-band
        >
          <WorkspacePageContainer className="py-3">
            <SettingsScopeSentence />
          </WorkspacePageContainer>
        </div>
        {children}
      </div>
    </PinnedScopeSentenceContext>
  );
}

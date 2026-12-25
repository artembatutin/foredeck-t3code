import { useGT } from "gt-react";
import { InfoIcon } from "lucide-react";
import { createContext, use, type ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../../components/ui/popover";

const CompactSettingRowsContext = createContext(false);

/**
 * Settings rows below show their description from an info button beside the title, and leave out
 * environment-wide settings, which a project cannot change.
 */
export function CompactSettingRows({ children }: { readonly children: ReactNode }) {
  return <CompactSettingRowsContext value>{children}</CompactSettingRowsContext>;
}

export function useCompactSettingRows(): boolean {
  return use(CompactSettingRowsContext);
}

/** What a setting does, on hover, focus or tap of an info button. */
export function SettingHelp({
  about,
  children,
}: {
  /** The setting's name, which names the button for screen readers. */
  readonly about?: string | undefined;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  return (
    <Popover>
      <PopoverTrigger
        openOnHover
        delay={150}
        closeDelay={80}
        render={
          <Button
            size="icon-micro"
            variant="ghost-muted"
            aria-label={
              about === undefined ? gt`About this setting` : gt`About ${{ setting: about }}`
            }
          >
            <InfoIcon className="size-3.5" />
          </Button>
        }
      />
      <PopoverPopup side="top" tooltipStyle className="w-max max-w-72 whitespace-normal">
        {children}
      </PopoverPopup>
    </Popover>
  );
}

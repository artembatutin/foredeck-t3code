import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { FactoryIcon } from "lucide-react";

import { SidebarMenuButton, SidebarMenuItem, useSidebar } from "../../components/ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { useFactorySupported } from "./hooks";

/** The sidebar's Factory entry, shown once any environment advertises Factory. */
export function FactorySidebarItem() {
  const gt = useGT();
  const supported = useFactorySupported();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebar();
  if (!supported) return null;
  return (
    <SidebarMenuItem className="shrink-0">
      <Tooltip>
        <TooltipTrigger
          render={
            <SidebarMenuButton
              aria-label={gt("Factory", { $context: "navigation item for the Factory page" })}
              size="icon"
              onClick={() => {
                if (isMobile) setOpenMobile(false);
                void navigate({ to: "/factory" });
              }}
            >
              <FactoryIcon />
            </SidebarMenuButton>
          }
        />
        <TooltipPopup side="top">
          <T context="navigation item for the Factory page">Factory</T>
        </TooltipPopup>
      </Tooltip>
    </SidebarMenuItem>
  );
}

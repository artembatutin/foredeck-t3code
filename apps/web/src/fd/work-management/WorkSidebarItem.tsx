import { useLocation, useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ListChecksIcon } from "lucide-react";

import { SidebarMenuButton, SidebarMenuItem, useSidebar } from "../../components/ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { lastWorkSearch } from "../kept-place";
import { useWorkSupported } from "./state";

/** The sidebar's Work entry, shown once any environment advertises Work. */
export function WorkSidebarItem() {
  const gt = useGT();
  const supported = useWorkSupported();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebar();
  const active = useLocation({ select: (location) => location.pathname === "/work" });
  if (!supported) return null;
  return (
    <SidebarMenuItem className="shrink-0">
      <Tooltip>
        <TooltipTrigger
          render={
            <SidebarMenuButton
              aria-label={gt({ context: "navigation item for the work items page" })`Work`}
              size="icon"
              isActive={active}
              onClick={() => {
                // Navigating again would drop the open item and filters from the URL.
                if (active) return;
                if (isMobile) setOpenMobile(false);
                void navigate({ to: "/work", search: lastWorkSearch() });
              }}
            >
              <ListChecksIcon />
            </SidebarMenuButton>
          }
        />
        <TooltipPopup side="top">
          <T context="navigation item for the work items page">Work</T>
        </TooltipPopup>
      </Tooltip>
    </SidebarMenuItem>
  );
}

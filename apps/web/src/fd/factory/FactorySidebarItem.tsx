import { factoryNeedsYouCount } from "@t3tools/client-runtime/fd/factory";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { T, useGT, plural, part } from "gt-react";
import { FactoryIcon } from "lucide-react";

import { Badge } from "../../components/ui/badge";
import { SidebarMenuButton, SidebarMenuItem, useSidebar } from "../../components/ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { lastFactorySearch } from "../kept-place";
import { useFactoryFleet, useFactorySupported } from "./hooks";

/** The sidebar's Factory entry, shown once any environment advertises Factory. */
export function FactorySidebarItem() {
  const supported = useFactorySupported();
  if (!supported) return null;
  return <FactorySidebarButton />;
}

/** Reads the fleet only where Factory is served, to count the deliveries that need the owner. */
function FactorySidebarButton() {
  const gt = useGT();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebar();
  const active = useLocation({ select: (location) => location.pathname === "/factory" });
  const count = factoryNeedsYouCount(useFactoryFleet().rows);
  const label = gt({ context: "navigation item for the Factory page" })`Factory`;
  return (
    <SidebarMenuItem className="shrink-0">
      <Tooltip>
        <TooltipTrigger
          render={
            <SidebarMenuButton
              aria-label={
                count > 0
                  ? gt({
                      context: "navigation item for the Factory page, with how many need the user",
                    })`Factory, ${plural({ count }, { one: part`${{ count }} delivery needs you`, other: part`${{ count }} deliveries need you` })}`
                  : label
              }
              size="icon"
              isActive={active}
              onClick={() => {
                // Navigating again would drop the open item and filters from the URL.
                if (active) return;
                if (isMobile) setOpenMobile(false);
                void navigate({ to: "/factory", search: lastFactorySearch() });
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
      {count > 0 ? (
        <span aria-hidden className="pointer-events-none absolute -top-1 -right-1">
          <Badge variant="warning">{count}</Badge>
        </span>
      ) : null}
    </SidebarMenuItem>
  );
}

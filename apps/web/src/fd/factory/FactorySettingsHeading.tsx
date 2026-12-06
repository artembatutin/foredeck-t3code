import type { ReactNode } from "react";

import { useSettingsSearchTarget } from "../../components/settings/settingsLayout";
import type { ProjectSettingsSection } from "../work-management";

/**
 * A Factory settings block's heading, which a link to that block opens Settings at. It mounts
 * once the settings load, and the layout scrolls to a target only as it mounts.
 */
export function FactorySettingsHeading({
  id,
  children,
}: {
  readonly id: Extract<ProjectSettingsSection, `factory-${string}`>;
  readonly children: ReactNode;
}) {
  const targetRef = useSettingsSearchTarget<HTMLHeadingElement>(id);
  return (
    <h4 id={id} ref={targetRef} tabIndex={-1} className="font-medium text-sm outline-none">
      {children}
    </h4>
  );
}

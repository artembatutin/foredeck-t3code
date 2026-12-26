import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { useGT } from "gt-react";
import { useRef } from "react";

import { useSettingsScope } from "../../components/settings/SettingsScopeContext";
import { SettingResetButton, SettingsRow } from "../../components/settings/settingsLayout";
import { useSearchableSetting } from "../../components/settings/settingsSearch";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "../../components/settings/useScopedSettings";
import { Input } from "../../components/ui/input";

const DEFAULT_PATTERNS = DEFAULT_SERVER_SETTINGS.branchProtection.patterns;

/** Which branches no cleanup and no Delete takes. */
export function ProtectedBranchesRow() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const { targets } = useSettingsScope();
  const { patterns } = useScopedSettings().branchProtection;
  const mixed = useScopedSettingsMixed(["branchProtection"]);
  const update = useUpdateScopedSettings();
  const edited = useRef(false);
  const text = patterns.join(", ");
  const scopeKey = targets.map((target) => `${target.environmentId}:${target.projectId}`).join(",");
  return (
    <SettingsRow
      serverScoped
      settingKeys={["branchProtection"]}
      {...searchableSetting("worktree-protected-branches")}
      description={gt`Never deleted, along with the default branch. Separate patterns with commas; ${{ star: "*" }} matches anything. Factory still deletes a parent's own branch once it is merged.`}
      resetAction={
        mixed || text !== DEFAULT_PATTERNS.join(", ") ? (
          <SettingResetButton
            ariaLabel={gt`Reset protected branches to default`}
            onClick={() => update({ branchProtection: { patterns: DEFAULT_PATTERNS } })}
          />
        ) : null
      }
      control={
        <Input
          key={`${scopeKey}:${mixed}:${text}`}
          aria-label={gt`Protected branches`}
          autoCapitalize="none"
          spellCheck={false}
          placeholder={
            mixed ? gt({ context: "values differ across targets" })`Mixed` : gt`No patterns`
          }
          defaultValue={mixed ? "" : text}
          onChange={() => {
            edited.current = true;
          }}
          onBlur={(event) => {
            const next = event.target.value
              .split(",")
              .map((pattern) => pattern.trim())
              .filter((pattern) => pattern.length > 0);
            if (edited.current && (mixed || next.join(", ") !== text)) {
              update({ branchProtection: { patterns: next } });
            }
            edited.current = false;
          }}
        />
      }
    />
  );
}

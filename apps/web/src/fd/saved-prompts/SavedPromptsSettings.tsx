import { T, useGT } from "gt-react";
import { PlusIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import {
  useOptionalSettingsScope,
  useSettingsScope,
} from "~/components/settings/SettingsScopeContext";
import {
  useScopedSettings,
  useScopedSettingsWriteAllowed,
  useUpdateScopedSettings,
} from "~/components/settings/useScopedSettings";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import { randomUUID } from "~/lib/utils";

import {
  addSavedPrompt,
  NAME_MAX_LENGTH,
  SAVED_PROMPT_REFUSAL_TEXT,
  type SavedPromptRefusal,
  sharedSavedPrompts,
} from "./savedPrompts";

const SAVED_PROMPTS_MANAGED_PATHS = ["savedPrompts"] as const;

/** The project's reusable prompts, stored with its settings on the environment. */
export function SavedPromptsSettings() {
  const scope = useOptionalSettingsScope();
  if (scope === null) return null;
  const kind = scope.scope.kind;
  return (kind === "project" || kind === "checkout") &&
    !scope.scope.members.every((member) => member.isScratch) ? (
    <SavedPromptsSection label={scope.scope.label} />
  ) : null;
}

function SavedPromptsSection({ label }: { label: string }) {
  const gt = useGT();
  const shown = useScopedSettings((settings) => settings.savedPrompts);
  const { targets } = useSettingsScope();
  const shared = sharedSavedPrompts(targets.map((target) => target.settings.savedPrompts));
  const prompts = shared ?? shown;
  const update = useUpdateScopedSettings();
  const writable = useScopedSettingsWriteAllowed() && shared !== null;
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [refusal, setRefusal] = useState<SavedPromptRefusal | null>(null);

  const add = () => {
    const result = addSavedPrompt(prompts, { id: randomUUID(), name, prompt });
    if ("refusal" in result) {
      setRefusal(result.refusal);
      return;
    }
    setRefusal(null);
    setName("");
    setPrompt("");
    update({ savedPrompts: result.prompts });
  };

  return (
    <SettingsSection id="saved-prompts" title={gt("Saved prompts")}>
      <SettingsRow
        serverScoped
        managedPaths={SAVED_PROMPTS_MANAGED_PATHS}
        title={gt("Saved prompts")}
        description={gt(
          "Reusable prompts for {label}. Insert one from the composer's saved prompts menu.",
          { label },
        )}
        status={
          shared === null
            ? gt(
                "These checkouts keep different saved prompts. Pick one checkout to edit its list.",
              )
            : undefined
        }
      >
        <div className="mt-3 flex flex-col gap-2 pb-2">
          {prompts.length > 0 ? (
            <ul aria-label={gt("Saved prompts")} className="flex flex-col gap-1.5">
              {prompts.map((entry) => (
                <li
                  key={entry.id}
                  className="flex items-start gap-2 rounded-md border border-border/60 bg-muted/30 py-1.5 pr-1 pl-2.5"
                >
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="truncate font-medium text-sm">{entry.name}</span>
                    <span className="line-clamp-2 whitespace-pre-wrap text-muted-foreground text-xs">
                      {entry.prompt}
                    </span>
                  </span>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost-muted"
                    disabled={!writable}
                    aria-label={gt("Remove {name}", { name: entry.name })}
                    onClick={() =>
                      update({ savedPrompts: prompts.filter((other) => other.id !== entry.id) })
                    }
                  >
                    <XIcon />
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
          <Input
            value={name}
            maxLength={NAME_MAX_LENGTH}
            disabled={!writable}
            placeholder={gt("Name, such as Review this branch")}
            aria-label={gt("Saved prompt name")}
            onChange={(event) => setName(event.target.value)}
          />
          <Textarea
            value={prompt}
            rows={3}
            disabled={!writable}
            placeholder={gt("Prompt text")}
            aria-label={gt("Saved prompt text")}
            onChange={(event) => setPrompt(event.target.value)}
          />
          <div className="flex items-center justify-between gap-3">
            <p role="status" className="text-destructive-foreground text-xs">
              {refusal ? SAVED_PROMPT_REFUSAL_TEXT[refusal] : null}
            </p>
            <Button type="button" variant="outline" disabled={!writable} onClick={add}>
              <PlusIcon />
              <T>Save prompt</T>
            </Button>
          </div>
        </div>
      </SettingsRow>
    </SettingsSection>
  );
}

import { T, useGT } from "gt-react";
import { PencilIcon, PlusIcon, XIcon } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";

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
import { toastManager } from "~/components/ui/toast";
import { randomUUID } from "~/lib/utils";

import {
  addSavedPrompt,
  editSavedPrompt,
  NAME_MAX_LENGTH,
  PROMPT_MAX_LENGTH,
  restoreSavedPrompt,
  type SavedPrompt,
  type SavedPromptRefusal,
  SAVED_PROMPTS_MAX,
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

function useRefusalText() {
  const gt = useGT();
  return (refusal: SavedPromptRefusal) => {
    switch (refusal) {
      case "name":
        return gt`Give the prompt a name of at most ${{ max: NAME_MAX_LENGTH }} characters.`;
      case "prompt":
        return gt`Write a prompt of at most ${{ max: PROMPT_MAX_LENGTH.toLocaleString() }} characters.`;
      case "duplicate":
        return gt`Another saved prompt already has this name.`;
      case "full":
        return gt`A project keeps at most ${{ max: SAVED_PROMPTS_MAX }} saved prompts. Remove one first.`;
    }
  };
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
  const [adding, setAdding] = useState(false);
  // A failed save puts its text back, which opens the form again.
  const formShown = adding || name !== "" || prompt !== "";
  const [refusal, setRefusal] = useState<SavedPromptRefusal | null>(null);
  const [editing, setEditing] = useState<SavedPrompt | null>(null);
  const [editRefusal, setEditRefusal] = useState<SavedPromptRefusal | null>(null);
  const refusalText = useRefusalText();
  const latestPrompts = useRef(prompts);
  const latestDraft = useRef({ name, prompt });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a removal's Undo or a failed add, settled later, reads the list and the form as they are then
  useEffect(() => {
    latestPrompts.current = prompts;
    latestDraft.current = { name, prompt };
  });

  const remove = (entry: SavedPrompt, index: number) => {
    update({ savedPrompts: prompts.filter((other) => other.id !== entry.id) });
    const id = toastManager.add({
      type: "info",
      title: gt`Removed ${{ name: entry.name }}`,
      actionProps: {
        children: gt`Undo`,
        onClick: () => {
          toastManager.close(id);
          const restored = restoreSavedPrompt(latestPrompts.current, entry, index);
          if (restored !== null) update({ savedPrompts: restored });
        },
      },
    });
  };

  const startEdit = (entry: SavedPrompt) => {
    setEditRefusal(null);
    setEditing(entry);
  };
  const cancelEdit = () => {
    setEditRefusal(null);
    setEditing(null);
  };
  const saveEdit = () => {
    if (editing === null) return;
    const result = editSavedPrompt(prompts, editing);
    if ("refusal" in result) {
      setEditRefusal(result.refusal);
      return;
    }
    const edited = editing;
    cancelEdit();
    update(
      { savedPrompts: result.prompts },
      { onFailed: () => setEditing((current) => current ?? edited) },
    );
  };
  const cancelOnEscape = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    cancelEdit();
  };

  const closeForm = () => {
    setAdding(false);
    setRefusal(null);
    setName("");
    setPrompt("");
  };

  const add = () => {
    const result = addSavedPrompt(prompts, { id: randomUUID(), name, prompt });
    if ("refusal" in result) {
      setRefusal(result.refusal);
      return;
    }
    closeForm();
    update(
      { savedPrompts: result.prompts },
      {
        onFailed: () => {
          if (latestDraft.current.name !== "" || latestDraft.current.prompt !== "") return;
          setName(name);
          setPrompt(prompt);
        },
      },
    );
  };

  return (
    <SettingsSection id="saved-prompts" title={gt`Saved prompts`}>
      <SettingsRow
        serverScoped
        managedPaths={SAVED_PROMPTS_MANAGED_PATHS}
        title={gt`Prompts`}
        description={gt`Reusable prompts for ${{ label }}. Insert one from the composer's saved prompts menu.`}
        status={
          shared === null
            ? gt`These checkouts keep different saved prompts. Pick one checkout to edit its list.`
            : undefined
        }
        control={
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!writable || formShown}
            onClick={() => setAdding(true)}
          >
            <PlusIcon />
            <T>Add prompt</T>
          </Button>
        }
      >
        <div className="mt-3 flex flex-col gap-2 pb-2 empty:hidden">
          {prompts.length > 0 ? (
            <ul aria-label={gt`Saved prompts`} className="flex flex-col gap-1.5">
              {prompts.map((entry, index) =>
                editing?.id === entry.id ? (
                  <li
                    key={entry.id}
                    className="flex flex-col gap-2 rounded-md border border-border/60 bg-muted/30 p-2"
                  >
                    <Input
                      value={editing.name}
                      maxLength={NAME_MAX_LENGTH}
                      aria-label={gt`Name of ${{ name: entry.name }}`}
                      onKeyDown={cancelOnEscape}
                      onChange={(event) => startEdit({ ...editing, name: event.target.value })}
                    />
                    <Textarea
                      value={editing.prompt}
                      rows={6}
                      aria-label={gt`Text of ${{ name: entry.name }}`}
                      onKeyDown={cancelOnEscape}
                      onChange={(event) => startEdit({ ...editing, prompt: event.target.value })}
                    />
                    <div className="flex items-center justify-between gap-3">
                      <p role="status" className="text-destructive-foreground text-xs">
                        {editRefusal ? refusalText(editRefusal) : null}
                      </p>
                      <div className="flex gap-2">
                        <Button type="button" variant="ghost" size="sm" onClick={cancelEdit}>
                          <T>Cancel</T>
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={!writable}
                          onClick={saveEdit}
                        >
                          <T>Save</T>
                        </Button>
                      </div>
                    </div>
                  </li>
                ) : (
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
                      variant="ghost"
                      disabled={!writable}
                      aria-label={gt`Edit ${{ name: entry.name }}`}
                      onClick={() => startEdit(entry)}
                    >
                      <PencilIcon />
                    </Button>
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost-destructive"
                      disabled={!writable}
                      aria-label={gt`Remove ${{ name: entry.name }}`}
                      onClick={() => remove(entry, index)}
                    >
                      <XIcon />
                    </Button>
                  </li>
                ),
              )}
            </ul>
          ) : null}
          {formShown ? (
            <>
              <Input
                value={name}
                maxLength={NAME_MAX_LENGTH}
                disabled={!writable}
                placeholder={gt`Name, such as Review this branch`}
                aria-label={gt`Saved prompt name`}
                onChange={(event) => {
                  setRefusal(null);
                  setName(event.target.value);
                }}
              />
              <Textarea
                value={prompt}
                rows={3}
                disabled={!writable}
                placeholder={gt`Prompt text`}
                aria-label={gt`Saved prompt text`}
                onChange={(event) => {
                  setRefusal(null);
                  setPrompt(event.target.value);
                }}
              />
              <div className="flex items-center justify-between gap-3">
                <p role="status" className="text-destructive-foreground text-xs">
                  {refusal ? refusalText(refusal) : null}
                </p>
                <div className="flex gap-2">
                  <Button type="button" size="sm" variant="ghost" onClick={closeForm}>
                    <T>Cancel</T>
                  </Button>
                  <Button type="button" size="sm" disabled={!writable} onClick={add}>
                    <T>Save prompt</T>
                  </Button>
                </div>
              </div>
            </>
          ) : null}
        </div>
      </SettingsRow>
    </SettingsSection>
  );
}

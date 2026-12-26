import type { ServerSettings } from "@t3tools/contracts/settings";
import {
  SAVED_PROMPT_NAME_MAX_LENGTH as NAME_MAX_LENGTH,
  SAVED_PROMPT_TEXT_MAX_LENGTH as PROMPT_MAX_LENGTH,
  SAVED_PROMPTS_MAX,
} from "@t3tools/contracts/fd/saved-prompts";

export type SavedPrompt = ServerSettings["savedPrompts"][number];

export { NAME_MAX_LENGTH, PROMPT_MAX_LENGTH, SAVED_PROMPTS_MAX };

/**
 * The list every checkout in the scope holds, or null when they differ. A project-wide
 * write stores one list on all of them, so editing a differing set would drop prompts.
 */
export function sharedSavedPrompts(
  lists: readonly (readonly SavedPrompt[])[],
): readonly SavedPrompt[] | null {
  const [first = [], ...rest] = lists;
  const same = rest.every(
    (list) =>
      list.length === first.length &&
      list.every((entry, index) => {
        const other = first[index];
        return (
          other !== undefined &&
          other.id === entry.id &&
          other.name === entry.name &&
          other.prompt === entry.prompt
        );
      }),
  );
  return same ? first : null;
}

export type SavedPromptRefusal = "name" | "prompt" | "duplicate" | "full";

type SavedPromptResult =
  | { readonly prompts: readonly SavedPrompt[] }
  | { readonly refusal: SavedPromptRefusal };

function checkSavedPrompt(
  prompts: readonly SavedPrompt[],
  input: { readonly id: string; readonly name: string; readonly prompt: string },
): SavedPrompt | { readonly refusal: SavedPromptRefusal } {
  const name = input.name.trim();
  const prompt = input.prompt.trim();
  if (name.length === 0 || name.length > NAME_MAX_LENGTH) return { refusal: "name" };
  if (prompt.length === 0 || prompt.length > PROMPT_MAX_LENGTH) return { refusal: "prompt" };
  const key = name.toLocaleLowerCase();
  if (prompts.some((entry) => entry.id !== input.id && entry.name.toLocaleLowerCase() === key)) {
    return { refusal: "duplicate" };
  }
  return { id: input.id, name, prompt };
}

/** Adds a prompt, or says why the list cannot take it. Names are unique without regard to case. */
export function addSavedPrompt(
  prompts: readonly SavedPrompt[],
  input: { readonly id: string; readonly name: string; readonly prompt: string },
): SavedPromptResult {
  const checked = checkSavedPrompt(prompts, input);
  if ("refusal" in checked) return checked;
  if (prompts.length >= SAVED_PROMPTS_MAX) return { refusal: "full" };
  return { prompts: [...prompts, checked] };
}

/** Changes the prompt with `input.id` in place, by the same rules as adding it. */
export function editSavedPrompt(
  prompts: readonly SavedPrompt[],
  input: { readonly id: string; readonly name: string; readonly prompt: string },
): SavedPromptResult {
  const checked = checkSavedPrompt(prompts, input);
  if ("refusal" in checked) return checked;
  return { prompts: prompts.map((entry) => (entry.id === input.id ? checked : entry)) };
}

/**
 * Puts a removed prompt back at `index` (or at the end of a shorter list), or null when the list
 * already holds its id or its name without regard to case, or is full.
 */
export function restoreSavedPrompt(
  prompts: readonly SavedPrompt[],
  removed: SavedPrompt,
  index: number,
): readonly SavedPrompt[] | null {
  const key = removed.name.toLocaleLowerCase();
  if (
    prompts.length >= SAVED_PROMPTS_MAX ||
    prompts.some((entry) => entry.id === removed.id || entry.name.toLocaleLowerCase() === key)
  ) {
    return null;
  }
  const at = Math.min(index, prompts.length);
  return [...prompts.slice(0, at), removed, ...prompts.slice(at)];
}

/** Where "Edit in project settings" goes: the project's settings, at the Saved prompts section. */
export function savedPromptsSettingsLink(projectKey: string) {
  return {
    to: "/settings/projects",
    search: { project: projectKey },
    hash: "saved-prompts",
  } as const;
}

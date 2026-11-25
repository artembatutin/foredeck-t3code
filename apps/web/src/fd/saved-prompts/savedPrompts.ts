import type { ServerSettings } from "@t3tools/contracts";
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

/** Adds a prompt, or says why the list cannot take it. Names are unique without regard to case. */
export function addSavedPrompt(
  prompts: readonly SavedPrompt[],
  input: { readonly id: string; readonly name: string; readonly prompt: string },
): { readonly prompts: readonly SavedPrompt[] } | { readonly refusal: SavedPromptRefusal } {
  const name = input.name.trim();
  const prompt = input.prompt.trim();
  if (name.length === 0 || name.length > NAME_MAX_LENGTH) return { refusal: "name" };
  if (prompt.length === 0 || prompt.length > PROMPT_MAX_LENGTH) return { refusal: "prompt" };
  if (prompts.length >= SAVED_PROMPTS_MAX) return { refusal: "full" };
  const key = name.toLocaleLowerCase();
  if (prompts.some((entry) => entry.name.toLocaleLowerCase() === key)) {
    return { refusal: "duplicate" };
  }
  return { prompts: [...prompts, { id: input.id, name, prompt }] };
}

export const SAVED_PROMPT_REFUSAL_TEXT: Record<SavedPromptRefusal, string> = {
  name: `Give the prompt a name of at most ${NAME_MAX_LENGTH} characters.`,
  prompt: `Write a prompt of at most ${PROMPT_MAX_LENGTH.toLocaleString()} characters.`,
  duplicate: "Another saved prompt already has this name.",
  full: `A project keeps at most ${SAVED_PROMPTS_MAX} saved prompts. Remove one first.`,
};

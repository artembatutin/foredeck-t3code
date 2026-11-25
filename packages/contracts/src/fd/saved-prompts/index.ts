import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "../../baseSchemas.ts";

export const SAVED_PROMPT_NAME_MAX_LENGTH = 80;
export const SAVED_PROMPT_TEXT_MAX_LENGTH = 8_000;
export const SAVED_PROMPTS_MAX = 50;

/** A prompt kept with a project's settings, so every client of the environment can reuse it. */
export const SavedPrompt = Schema.Struct({
  id: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(SAVED_PROMPT_NAME_MAX_LENGTH)),
  prompt: TrimmedNonEmptyString.check(Schema.isMaxLength(SAVED_PROMPT_TEXT_MAX_LENGTH)),
});
export type SavedPrompt = typeof SavedPrompt.Type;

export const SavedPrompts = Schema.Array(SavedPrompt).check(Schema.isMaxLength(SAVED_PROMPTS_MAX));
export type SavedPrompts = typeof SavedPrompts.Type;

/**
 * The select options providers name a model's effort with: `effort` (Claude, Cursor),
 * `reasoningEffort` (Codex, Grok, Muse), `reasoning` (Cursor), `variant` (OpenCode's reasoning
 * variants) and `thinking` (Pi's levels). ACP registry agents name theirs freely and their
 * descriptors do not keep the `thought_level` category, so their turns are not escalated.
 */
const EFFORT_OPTION_IDS: ReadonlySet<string> = new Set([
  "effort",
  "reasoningEffort",
  "reasoning",
  "variant",
  "thinking",
]);

/** Whether a model's select option with this id is its effort, which high-risk effort raises. */
export const isFactoryEffortOptionId = (id: string): boolean => EFFORT_OPTION_IDS.has(id);

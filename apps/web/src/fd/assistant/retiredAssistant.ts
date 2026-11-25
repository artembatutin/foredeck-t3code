import { ASSISTANT_THREAD_TITLE } from "@t3tools/client-runtime/fd/assistant";
import { isAssistantThread, isProjectAssistantThread } from "@t3tools/shared/fd/assistant";

export const RETIRED_ASSISTANT_TITLE = "Assistant · all projects (retired)";

// Titles the assistant was created with; anything else is the owner's own name for it.
const DEFAULT_TITLES: ReadonlySet<string> = new Set([ASSISTANT_THREAD_TITLE, "Assistant"]);

interface Titled {
  readonly id: string;
  readonly title: string;
}

// Labelled copies keep their identity across renders, so memoized rows stay cached.
const labelled = new WeakMap<Titled, Titled>();

/**
 * Names the assistant that predates per-project ones, so its thread does not pass for a normal
 * one. A title the owner chose is kept and marked.
 */
export function labelRetiredAssistant<T extends Titled>(thread: T): T {
  if (!isAssistantThread(thread.id) || isProjectAssistantThread(thread.id)) return thread;
  const cached = labelled.get(thread);
  if (cached) return cached as T;
  const title = DEFAULT_TITLES.has(thread.title)
    ? RETIRED_ASSISTANT_TITLE
    : `${thread.title} (retired assistant)`;
  const copy = { ...thread, title };
  labelled.set(thread, copy);
  return copy;
}

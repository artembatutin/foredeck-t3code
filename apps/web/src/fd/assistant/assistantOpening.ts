import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { create } from "zustand";

/**
 * The Assistant opens in flight, one per environment. Module state because every mounted entry
 * shares them, and the index landing reads them: a draft it started while an open is in flight
 * would replace the Assistant.
 */
const useOpeningStore = create<{ readonly opening: ReadonlySet<EnvironmentId> }>(() => ({
  opening: new Set(),
}));

/** Claims this environment's open, synchronously; false while another click holds it. */
export const beginAssistantOpen = (environmentId: EnvironmentId): boolean => {
  const { opening } = useOpeningStore.getState();
  if (opening.has(environmentId)) return false;
  useOpeningStore.setState({ opening: new Set([...opening, environmentId]) });
  return true;
};

export const endAssistantOpen = (environmentId: EnvironmentId): void => {
  const opening = new Set(useOpeningStore.getState().opening);
  opening.delete(environmentId);
  useOpeningStore.setState({ opening });
};

export const useAssistantOpening = (environmentId: EnvironmentId | null): boolean =>
  useOpeningStore((state) => environmentId !== null && state.opening.has(environmentId));

/** Whether the Assistant is opening on any environment. */
export const useAssistantOpenPending = (): boolean =>
  useOpeningStore((state) => state.opening.size > 0);

export {
  dispatchAssistantCreate,
  resetAssistantOpeningForTests,
} from "@t3tools/client-runtime/fd/assistant";

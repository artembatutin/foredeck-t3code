import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { create } from "zustand";

import { type ChatThreadActionContext, startNewThreadFromContext } from "~/lib/chatThreadActions";

interface DraftProjectPickerRequestState {
  readonly requested: boolean;
  readonly setRequested: (requested: boolean) => void;
}

/** Set when a new thread should land with its project picker already open. */
export const useDraftProjectPickerRequest = create<DraftProjectPickerRequestState>((set) => ({
  requested: false,
  setRequested: (requested) => set({ requested }),
}));

interface ScratchActions {
  readonly scratchEnvironmentId: (fallback: EnvironmentId | null) => EnvironmentId | null;
  readonly openScratchProject: (
    environmentId: EnvironmentId,
  ) => Promise<{ readonly environmentId: EnvironmentId; readonly id: ProjectId } | null>;
}

/**
 * Starts a new thread whose project is still to be chosen: in the current
 * project when there is one, else without a project, with the composer's
 * project picker open. `fallback` runs when neither draft can be opened.
 */
export async function startNewThreadChoosingProject(input: {
  readonly context: ChatThreadActionContext;
  readonly scratch: ScratchActions;
  readonly fallback: () => void;
}): Promise<void> {
  const { context, scratch } = input;
  const { setRequested } = useDraftProjectPickerRequest.getState();
  // Requested before the draft mounts, so the picker opens with it, not after.
  setRequested(true);
  try {
    if (await startNewThreadFromContext(context)) return;
    const environmentId = scratch.scratchEnvironmentId(null);
    const project = environmentId === null ? null : await scratch.openScratchProject(environmentId);
    if (project) {
      await context.handleNewThread(scopeProjectRef(project.environmentId, project.id));
      return;
    }
  } catch (error) {
    setRequested(false);
    throw error;
  }
  setRequested(false);
  input.fallback();
}

import {
  ASSISTANT_THREAD_TITLE,
  assistantThreadId,
  dispatchAssistantCreate,
  findAssistantThread,
  resolveAssistantModelSelection,
} from "@t3tools/client-runtime/fd/assistant";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { type EnvironmentId, type ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { useState } from "react";

import { useOpenWorkspaceDetail } from "../../features/layout/useOpenWorkspaceDetail";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentServerConfigsAtom } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useStickyComposerModelSelection } from "../../state/use-composer-drafts";
import { workspaceConnections } from "../../state/workspace";
import { assistantCommands } from "./state";

/** Why an open stopped; `needsProvider` is fixed in provider settings, not by trying again. */
export interface AssistantOpenFailure {
  readonly message: string;
  readonly needsProvider: boolean;
}

const refused = (message: string, needsProvider = false): AssistantOpenFailure => ({
  message,
  needsProvider,
});

const refusal = (failure: unknown) =>
  refused(
    `${failure instanceof Error ? failure.message : "The environment refused."} Check the connection to this environment and try again.`,
  );

// Opens in flight, one per project across every mounted entry.
const opening = new Set<string>();

/** An acknowledgement can beat the shell stream, and the thread screen needs the shell. */
function waitForThreadShell(environmentId: EnvironmentId, threadId: ThreadId, timeoutMs = 10_000) {
  const atom = environmentThreadShells.threadShellAtom({ environmentId, threadId });
  if (appAtomRegistry.get(atom) !== null) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    let unsubscribe: (() => void) | null = null;
    const timeout = setTimeout(() => {
      unsubscribe?.();
      resolve(false);
    }, timeoutMs);
    const finish = (shell: unknown) => {
      if (shell === null) return;
      clearTimeout(timeout);
      unsubscribe?.();
      resolve(true);
    };
    unsubscribe = appAtomRegistry.subscribe(atom, finish);
    finish(appAtomRegistry.get(atom));
  });
}

/**
 * Opens a project's one assistant conversation: the open thread, else the archived one
 * restored, else a new one created under the fixed id every client shares.
 */
export function useOpenAssistant() {
  const openDetail = useOpenWorkspaceDetail();
  const create = useAtomCommand(threadEnvironment.create, { reportFailure: false });
  const unarchive = useAtomCommand(threadEnvironment.unarchive, { reportFailure: false });
  const readArchived = useAtomCommand(assistantCommands.readArchivedThreads, {
    reportFailure: false,
  });
  const stickyModelSelection = useStickyComposerModelSelection();
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<AssistantOpenFailure | null>(null);

  const openThread = (environmentId: EnvironmentId, threadId: ThreadId) =>
    openDetail({ name: "Thread", params: { environmentId, threadId } });

  const openOnceShellArrives = async (environmentId: EnvironmentId, threadId: ThreadId) => {
    if (!(await waitForThreadShell(environmentId, threadId))) {
      return refused(
        "The assistant was saved, but has not reached this device yet. Check the connection to this environment and try again.",
      );
    }
    openThread(environmentId, threadId);
    return null;
  };

  const run = async (
    environmentId: EnvironmentId,
    projectId: ProjectId,
  ): Promise<AssistantOpenFailure | null> => {
    const threadId = assistantThreadId(projectId);
    // Read now, not from a render: an open that just ended may have published it.
    const existing = findAssistantThread(
      appAtomRegistry.get(environmentThreadShells.threadShellsAtom),
      environmentId,
      projectId,
    );
    if (existing && !existing.archivedAt) {
      openThread(environmentId, existing.id);
      return null;
    }
    const environment = appAtomRegistry
      .get(workspaceConnections.environmentsAtom)
      .find((entry) => entry.environmentId === environmentId);
    const serverConfig = appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId);
    if (environment?.connectionState !== "connected" || serverConfig === undefined) {
      return refused("Connect to this environment before opening the assistant.");
    }
    if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) {
      return refused(
        "This device is not allowed to run agents on this environment. Pair it again with that access.",
      );
    }
    // Archiving takes a thread out of the active shells, and replaying its create changes
    // nothing, so the archive decides whether to restore this assistant or create it.
    const archive = await readArchived({ environmentId, input: {} });
    if (archive._tag === "Failure") return refusal(squashAtomCommandFailure(archive));
    const archived = archive.value.threads.find((thread) => thread.id === threadId);
    if (archived) {
      const restored = await unarchive({ environmentId, input: { threadId: archived.id } });
      if (restored._tag === "Failure") return refusal(squashAtomCommandFailure(restored));
      return openOnceShellArrives(environmentId, archived.id);
    }
    const modelSelection = resolveAssistantModelSelection({
      providers: serverConfig.providers,
      preferred: [stickyModelSelection, serverConfig.settings.defaultModelSelection],
      project: { projectId, settings: serverConfig.settings },
    });
    if (!modelSelection) {
      return refused(
        "No provider on this environment is signed in and ready. Sign one in, then open the conversation.",
        true,
      );
    }
    // Creating the shell does not enqueue a message or start a provider turn.
    const result = await dispatchAssistantCreate(environmentId, threadId, (commandId) =>
      create({
        environmentId,
        input: {
          commandId,
          threadId,
          projectId,
          title: ASSISTANT_THREAD_TITLE,
          modelSelection,
          runtimeMode: serverConfig.settings.defaultRuntimeMode,
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        },
      }),
    );
    if (result._tag === "Failure") return refusal(squashAtomCommandFailure(result));
    return openOnceShellArrives(environmentId, threadId);
  };

  const open = async (environmentId: EnvironmentId, projectId: ProjectId) => {
    const key = `${environmentId}:${projectId}`;
    if (opening.has(key)) return;
    opening.add(key);
    setPending(true);
    setFailure(null);
    await run(environmentId, projectId)
      .then(setFailure)
      .finally(() => {
        opening.delete(key);
        setPending(false);
      });
  };

  return { open, pending, failure };
}

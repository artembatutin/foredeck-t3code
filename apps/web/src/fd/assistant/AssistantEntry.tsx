import { useNavigate } from "@tanstack/react-router";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { type ThreadId, type EnvironmentId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import { type ScopedProjectRef } from "@t3tools/contracts/environment";
import {
  ASSISTANT_THREAD_TITLE,
  assistantThreadId,
  findAssistantThread,
  resolveAssistantModelSelection,
} from "@t3tools/client-runtime/fd/assistant";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { msg, useGT, useMessages } from "gt-react";
import { BotIcon } from "lucide-react";
import { SidebarHeaderIconButton } from "~/components/sidebar/SidebarThreadHeader";
import { Button } from "~/components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import type { MessageResolver } from "~/i18n/messages";
import { useThreadActions } from "~/hooks/useThreadActions";
import {
  readThreadShells,
  useAllEnvironmentShellsBootstrapped,
  waitForThreadShell,
} from "~/state/entities";
import { useComposerDraftStore } from "~/composerDraftStore";
import { readEnvironment } from "~/state/environments";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment, threadFamilies } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import {
  beginAssistantOpen,
  dispatchAssistantCreate,
  endAssistantOpen,
  useAssistantOpening,
} from "./assistantOpening";
import { useWorkToasts } from "../work-management";
import { readArchivedThreads } from "./commands";

const refusal = (failure: unknown, resolve: MessageResolver) => {
  const reason =
    failure instanceof Error ? failure.message : resolve(msg("The environment refused."));
  return new Error(
    resolve(msg`${{ reason }} Check the connection to this environment and try again.`),
  );
};

/** Opening one project's assistant: restores or creates its thread, then shows it. */
function useAssistantOpen(projectRef: ScopedProjectRef | null) {
  const gt = useGT();
  const toasts = useWorkToasts();
  const messages = useMessages();
  const environmentId = projectRef?.environmentId ?? null;
  const navigate = useNavigate();
  const ready = useAllEnvironmentShellsBootstrapped();
  const create = useOrchestrationCommand(threadEnvironment.create, { reportFailure: false });
  const readArchived = useAtomCommand(readArchivedThreads, { reportFailure: false });
  const { unarchiveThread } = useThreadActions();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const opening = useAssistantOpening(environmentId);

  // An acknowledgement can beat the shell stream, and the thread route sends a thread it cannot
  // find to the index, which starts a draft in place of the Assistant.
  const openOnceShellArrives = async (environmentId: EnvironmentId, threadId: ThreadId) => {
    if (!(await waitForThreadShell(scopeThreadRef(environmentId, threadId)))) {
      throw new Error(
        gt`The assistant was saved, but has not reached this window yet. Check the connection to this environment and try again.`,
      );
    }
    await navigate({ to: "/$environmentId/$threadId", params: { environmentId, threadId } });
  };

  const open = async () => {
    if (!projectRef || !environmentId || !canOperate || !ready) return;
    if (!beginAssistantOpen(environmentId)) return;
    // One stable identity per project, including concurrent clients.
    const threadId = assistantThreadId(projectRef.projectId);
    // The shell leaves out older settled threads; its family read brings the Assistant back in.
    const releaseFamily = threadFamilies.mount(appAtomRegistry, environmentId, threadId);
    const attempt = async () => {
      // Read now, not from this render: an open that just ended may have published it.
      const existing = findAssistantThread(readThreadShells(), environmentId, projectRef.projectId);
      if (existing && !existing.archivedAt) {
        await navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId, threadId: existing.id },
        });
        return;
      }
      const environment = readEnvironment(environmentId);
      if (environment?.connection.phase !== "connected" || !environment.serverConfig) {
        throw new Error(gt`Connect to this environment before opening the assistant.`);
      }
      // Archiving takes a thread out of the active shells, and replaying its create changes
      // nothing, so the archive decides whether to restore this Assistant or create it.
      const archive = await readArchived({ environmentId, input: {} });
      if (archive._tag === "Failure") throw refusal(squashAtomCommandFailure(archive), messages);
      const archived = archive.value.threads.find((thread) => thread.id === threadId);
      if (archived) {
        const restored = await unarchiveThread(scopeThreadRef(environmentId, archived.id));
        if (restored._tag === "Failure")
          throw refusal(squashAtomCommandFailure(restored), messages);
        await openOnceShellArrives(environmentId, archived.id);
        return;
      }
      const drafts = useComposerDraftStore.getState();
      const modelSelection = resolveAssistantModelSelection({
        providers: appAtomRegistry.get(serverEnvironment.providersValueAtom(environmentId)) ?? [],
        preferred: [
          drafts.stickyActiveProvider
            ? drafts.stickyModelSelectionByProvider[drafts.stickyActiveProvider]
            : null,
          environment.serverConfig.settings.defaultModelSelection,
        ],
        project: { projectId: projectRef.projectId, settings: environment.serverConfig.settings },
      });
      if (!modelSelection) {
        throw new Error(gt`Sign in a provider in Settings → Providers first.`);
      }
      // Creating a shell does not enqueue a message or start a provider turn.
      const { defaultRuntimeMode } = environment.serverConfig.settings;
      const result = await dispatchAssistantCreate(environmentId, threadId, (commandId) =>
        create({
          environmentId,
          input: {
            commandId,
            threadId,
            projectId: projectRef.projectId,
            title: ASSISTANT_THREAD_TITLE,
            modelSelection,
            runtimeMode: defaultRuntimeMode,
            interactionMode: "default",
            branch: null,
            worktreePath: null,
          },
        }),
      );
      if (result._tag === "Failure") throw refusal(squashAtomCommandFailure(result), messages);
      await openOnceShellArrives(environmentId, threadId);
    };
    await attempt()
      .catch((error: unknown) => {
        toasts.add({
          type: "error",
          title: gt`Could not open the assistant`,
          description: error instanceof Error ? error.message : gt`Please try again.`,
        });
      })
      .finally(() => {
        releaseFamily();
        endAssistantOpen(environmentId);
      });
  };

  return { open, opening, disabled: !environmentId || !ready || !canOperate || opening };
}

/** Opens the assistant of one project; disabled while no project is in view. */
export function AssistantEntry({
  projectRef,
  active = false,
}: {
  projectRef: ScopedProjectRef | null;
  active?: boolean;
}) {
  const gt = useGT();
  const { open, opening, disabled } = useAssistantOpen(projectRef);
  return (
    <SidebarHeaderIconButton
      label={
        opening
          ? gt`Opening assistant…`
          : projectRef
            ? gt`Project assistant`
            : gt`Open a project to use its assistant`
      }
      isActive={active}
      aria-current={active ? "page" : undefined}
      disabled={disabled}
      onClick={() => void open()}
    >
      <BotIcon />
    </SidebarHeaderIconButton>
  );
}

/** The assistant action on a project's sidebar row. A conversation without a project has none. */
export function ProjectRowAssistantButton(props: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  projectName: string;
  /** From the row's own project, so a row subscribes to no project list to learn it. */
  isScratch: boolean;
  /** The sidebar row this action belongs to, for keyboard reach. */
  rowId: string;
}) {
  const gt = useGT();
  const { open, disabled } = useAssistantOpen(
    scopeProjectRef(props.environmentId, props.projectId),
  );
  if (props.isScratch) return null;
  const label = gt`Assistant for ${{ project: props.projectName }}`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            data-sidebar-action-for={props.rowId}
            size="icon-xs"
            variant="ghost-muted"
            aria-label={label}
            disabled={disabled}
            onClick={() => void open()}
          />
        }
      >
        <BotIcon aria-hidden />
      </TooltipTrigger>
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}

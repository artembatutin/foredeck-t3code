import {
  CommandId,
  type EnvironmentId,
  type ProjectId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { OrchestrationV2DispatchCommandError } from "@t3tools/contracts/orchestrationV2";
import { projectAssistantThreadId } from "@t3tools/shared/fd/assistant";
import * as Schema from "effect/Schema";

import { scopedThreadKey, scopeThreadRef } from "../../environment/scoped.ts";
import { type AtomCommandResult, squashAtomCommandFailure } from "../../state/runtime.ts";

/** The one assistant thread of a project, the same id on every client. */
export const assistantThreadId = (projectId: ProjectId): ThreadId =>
  ThreadId.make(projectAssistantThreadId(projectId));

export const ASSISTANT_THREAD_TITLE = "Project assistant";

/** A project's assistant thread among the shells, archived or not. */
export const findAssistantThread = <
  Shell extends { readonly id: ThreadId; readonly environmentId: EnvironmentId },
>(
  shells: ReadonlyArray<Shell>,
  environmentId: EnvironmentId,
  projectId: ProjectId,
): Shell | undefined => {
  const threadId = assistantThreadId(projectId);
  return shells.find((thread) => thread.environmentId === environmentId && thread.id === threadId);
};

const isDispatchError = Schema.is(OrchestrationV2DispatchCommandError);

/** How far one open walks, a stop for a server that only ever refuses; the next goes on from there. */
const MAX_CREATES_PER_OPEN = 64;

/**
 * How many leading ids of each environment's sequence this client has seen refused. A receipt never
 * changes, so they need no asking again, and how many there can be has no limit.
 */
const refusedCreateIds = new Map<string, number>();

export const resetAssistantOpeningForTests = (): void => {
  refusedCreateIds.clear();
};

/**
 * Dispatches the Assistant's one create. A refused command id stays refused, so a rejection moves
 * to the next id of a fixed sequence; any other failure keeps the id, since the create may have
 * landed. Every client walks the same sequence, so at most one id is ever accepted.
 */
export const dispatchAssistantCreate = async <A, E>(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  dispatch: (commandId: CommandId) => Promise<AtomCommandResult<A, E>>,
): Promise<AtomCommandResult<A, E>> => {
  const key = scopedThreadKey(scopeThreadRef(environmentId, threadId));
  for (let walked = 1; ; walked += 1) {
    const attempt = (refusedCreateIds.get(key) ?? 0) + 1;
    const result = await dispatch(
      CommandId.make(attempt === 1 ? `create:${threadId}` : `create:${threadId}:${attempt}`),
    );
    if (result._tag !== "Failure") return result;
    const failure = squashAtomCommandFailure(result);
    if (!isDispatchError(failure) || failure.previouslyRejected !== true) return result;
    refusedCreateIds.set(key, attempt);
    if (walked === MAX_CREATES_PER_OPEN) return result;
  }
};

import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Alert } from "react-native";

import { useOpenWorkspaceDetail } from "../../features/layout/useOpenWorkspaceDetail";
import { useAtomCommand } from "../../state/use-atom-command";
import { reviewCommandError } from "./logic";
import { agentReviewCommands, useAgentReviewWritable } from "./state";

/** The pull request a review reads; the pull request screen's route params fit it. */
export interface AgentReviewTarget {
  readonly environmentId: string;
  readonly projectId: string;
  readonly host?: string | undefined;
  readonly repository: string;
  readonly number: number;
}

/**
 * Starts a review and opens its thread; a refusal shows as an alert. A sheet passes `onOpen` to
 * dismiss itself before the thread opens.
 */
export function useStartReview(options: { readonly onOpen?: () => void } = {}) {
  const gt = useGT();
  const openDetail = useOpenWorkspaceDetail();
  const startReview = useAtomCommand(agentReviewCommands.start, { reportFailure: false });
  const [starting, setStarting] = useState(false);
  const start = async (target: AgentReviewTarget) => {
    if (starting) return;
    setStarting(true);
    const environmentId = EnvironmentId.make(target.environmentId);
    const result = await startReview({
      environmentId,
      input: {
        projectId: ProjectId.make(target.projectId),
        repository: target.repository,
        number: target.number,
        ...(target.host === undefined ? {} : { host: target.host }),
      },
    });
    setStarting(false);
    if (result._tag === "Success") {
      options.onOpen?.();
      openDetail({ name: "Thread", params: { environmentId, threadId: result.value.threadId } });
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    Alert.alert(gt`Could not start the review`, reviewCommandError(result) ?? undefined);
  };
  return { starting, start };
}

export const REVIEW_WITH_AGENT_ACTION = "review-with-agent";

export interface ReviewWithAgentAction {
  readonly id: typeof REVIEW_WITH_AGENT_ACTION;
  readonly title: string;
  /** An SF Symbol both the native menus and the Android icon map know. */
  readonly icon: "stethoscope";
  readonly disabled: boolean;
  readonly start: () => void;
}

/**
 * Review with agent for the pull request a screen shows: null where the server does not serve
 * Agent review, the environment is not connected or this device may not start one.
 */
export function useReviewWithAgent(target: AgentReviewTarget): ReviewWithAgentAction | null {
  const gt = useGT();
  const offered = useAgentReviewWritable(
    EnvironmentId.make(target.environmentId),
    agentReviewCommands.start,
  );
  const { starting, start } = useStartReview();
  if (!offered) return null;
  return {
    id: REVIEW_WITH_AGENT_ACTION,
    title: starting ? gt`Starting review…` : gt`Review with agent`,
    icon: "stethoscope",
    disabled: starting,
    start: () => void start(target),
  };
}

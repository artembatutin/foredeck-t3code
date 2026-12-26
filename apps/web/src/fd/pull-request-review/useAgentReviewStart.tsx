import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { PullRequestRef } from "@t3tools/contracts/pullRequest";
import { useNavigate } from "@tanstack/react-router";
import { msg, mSource, T } from "gt-react";
import { BotIcon } from "lucide-react";
import { useAtomValue } from "@effect/atom-react";
import { useEffect, useEffectEvent, useState } from "react";
import { create } from "zustand";

import type { CommandPaletteActionItem } from "../../components/CommandPalette.logic";
import { ITEM_ICON_CLASS } from "../../components/CommandPalette.logic";
import { MenuItem } from "../../components/ui/menu";
import { toastManager } from "../../components/ui/toast";
import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { type MessageResolver } from "../../i18n/messages";
import { resolveShortcutCommand, type ShortcutMatchContext } from "../../keybindings";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { agentReviewCommands, useAgentReviewAvailable } from "./state";

export interface AgentReviewTarget {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly host?: string | undefined;
  readonly repository: string;
  readonly number: number;
}

export interface AgentReviewStart {
  /** Whether Review with agent is offered for this pull request at all. */
  readonly offered: boolean;
  readonly starting: boolean;
  readonly start: () => Promise<void>;
}

/** The open pull request that offers a review, for the palette; its page registers it. */
const useOpenReviewTarget = create<{ readonly target: AgentReviewTarget | null }>(() => ({
  target: null,
}));

/** Starts a review and opens its thread; a refusal shows as a toast. */
export function useStartReview() {
  const navigate = useNavigate();
  const startReview = useAtomCommand(agentReviewCommands.start, { reportFailure: false });
  const [starting, setStarting] = useState(false);
  const start = async (target: AgentReviewTarget) => {
    if (starting) return;
    setStarting(true);
    const { environmentId, projectId, host, repository, number } = target;
    const result = await startReview({
      environmentId,
      input: { projectId, repository, number, ...(host === undefined ? {} : { host }) },
    });
    setStarting(false);
    if (result._tag === "Success") {
      await navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(scopeThreadRef(environmentId, result.value.threadId)),
      });
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    toastManager.add({
      type: "error",
      title: mSource(msg("Could not start the review")),
      description: thrownErrorMessage(squashAtomCommandFailure(result), mSource) ?? undefined,
    });
  };
  return { starting, start };
}

/**
 * Review with agent for the pull request a page shows. Offered only where the server serves
 * Agent review and the page lets the user check the pull request out; `canCheckOut` carries the
 * page's source-control permission, which is the scope a start needs.
 */
export function useAgentReviewStart(
  input: Omit<AgentReviewTarget, "host"> & {
    readonly reference: Pick<PullRequestRef, "host">;
    readonly canCheckOut: boolean;
  },
): AgentReviewStart {
  const available = useAgentReviewAvailable(input.environmentId);
  const { starting, start } = useStartReview();
  const offered = available && input.canCheckOut;
  const { environmentId, projectId, repository, number } = input;
  const host = input.reference.host;
  const target: AgentReviewTarget = { environmentId, projectId, host, repository, number };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the palette lives outside this page and learns of the open pull request through this store while the page shows it.
  useEffect(() => {
    if (!offered) return;
    const mine: AgentReviewTarget = { environmentId, projectId, host, repository, number };
    useOpenReviewTarget.setState({ target: mine });
    return () => {
      if (useOpenReviewTarget.getState().target === mine)
        useOpenReviewTarget.setState({ target: null });
    };
  }, [offered, environmentId, projectId, host, repository, number]);
  return { offered, starting, start: () => (offered ? start(target) : Promise.resolve()) };
}

/**
 * The `pullRequest.reviewWithAgent` keybinding on the page that shows the pull request, gated as
 * the page's own copy-number shortcut is.
 */
export function useAgentReviewShortcut(
  review: AgentReviewStart,
  options: { readonly enabled: boolean; readonly getShortcutContext: () => ShortcutMatchContext },
) {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (
      !review.offered ||
      event.defaultPrevented ||
      isCommandPaletteOpen() ||
      (event.target instanceof Element && event.target.closest("[data-keybinding-capture]"))
    )
      return;
    const command = resolveShortcutCommand(event, keybindings, {
      context: options.getShortcutContext(),
    });
    if (command !== "pullRequest.reviewWithAgent") return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) void review.start();
  });
  const { enabled } = options;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window keydown capture listener for the review shortcut
  useEffect(() => {
    if (!enabled) return;
    const listener = (event: KeyboardEvent) => onKeyDown(event);
    window.addEventListener("keydown", listener, true);
    return () => window.removeEventListener("keydown", listener, true);
  }, [enabled]);
}

/** The palette's "Review this pull request" while a pull request that offers it is open. */
export function useAgentReviewPaletteActions(
  resolve: MessageResolver = mSource,
): ReadonlyArray<CommandPaletteActionItem> {
  const target = useOpenReviewTarget((state) => state.target);
  const { start } = useStartReview();
  if (target === null) return [];
  return [
    {
      kind: "action",
      value: "action:review-pull-request",
      searchTerms: ["review", "agent", "pull", "request", "merge", "mr", "pr", "concerns"],
      title: resolve(msg("Review this pull request")),
      icon: <BotIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "pullRequest.reviewWithAgent",
      run: () => start(target),
    },
  ];
}

/** The Review with agent item of the pull request page's Check out and ⋯ menus. */
export function ReviewWithAgentMenuItem({ review }: { readonly review: AgentReviewStart }) {
  if (!review.offered) return null;
  return (
    <MenuItem disabled={review.starting} onClick={() => void review.start()}>
      <BotIcon className="mt-1 size-3.5 shrink-0 self-start" />
      <span className="flex min-w-0 flex-col">
        <span>{review.starting ? <T>Starting review…</T> : <T>Review with agent</T>}</span>
        <span className="text-xs text-muted-foreground">
          <T>Its own worktree and thread. Proposes concerns for you to post or fix.</T>
        </span>
      </span>
    </MenuItem>
  );
}

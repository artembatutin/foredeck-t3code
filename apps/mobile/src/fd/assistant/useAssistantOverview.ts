import { useAtom } from "@effect/atom-react";
import { epochsMoved, OVERVIEW_CHANGE_SETTLE_MS } from "@t3tools/client-runtime/fd/assistant";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { useFocusEffect, useIsFocused } from "@react-navigation/native";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { useAtomCommand } from "../../state/use-atom-command";
import {
  assistantCommands,
  assistantOverviewAtom,
  useAssistantThread,
  useOverviewEpochs,
} from "./state";

/**
 * One environment's ideas and assignments. Read when its screen comes into focus, when the
 * environment connects, when the assistant finishes a turn (its idea and capture tools have then
 * run) and shortly after Factory or Work changes; streaming text reads nothing.
 */
export function useAssistantOverview(
  environmentId: EnvironmentId,
  connected: boolean,
  /** The project whose assistant's finished turns read again. */
  projectId: ProjectId | null,
) {
  const read = useAtomCommand(assistantCommands.readOverview, { reportFailure: false });
  const [overview, setOverview] = useAtom(assistantOverviewAtom(environmentId));
  const [failed, setFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  // Only the latest read started may land, so an older one finishing last changes nothing.
  const latestRead = useRef(0);
  const refresh = async () => {
    const request = ++latestRead.current;
    setRefreshing(true);
    const result = await read({ environmentId, input: {} });
    if (request !== latestRead.current) return;
    setRefreshing(false);
    setFailed(result._tag === "Failure");
    if (result._tag === "Success") setOverview(result.value);
  };
  const refreshRef = useRef(refresh);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the committed read to focus, epoch and timer callbacks that outlive a render
  useLayoutEffect(() => {
    refreshRef.current = refresh;
  });

  const manager = useAssistantThread(environmentId, projectId);
  const completedRunId = manager?.latestRun?.completedAt == null ? null : manager.latestRun.runId;
  useFocusEffect(
    useCallback(() => {
      if (connected) void refreshRef.current();
      return () => {
        latestRead.current += 1;
        setRefreshing(false);
      };
      // A turn completing while the screen is open reads again, as connecting does.
      // oxlint-disable-next-line react/memo-dependencies -- completedRunId and environmentId are triggers, not inputs
    }, [connected, completedRunId, environmentId]),
  );

  const { factory, work } = useOverviewEpochs(environmentId);
  const seen = useRef({ environmentId, epochs: { factory, work } });
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // A screen under another stays mounted; it reads on regaining focus, not on every change.
  const focused = useIsFocused();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- settles a burst of Factory and Work change-stream epochs into one overview read
  useEffect(() => {
    const previous = seen.current;
    const epochs = { factory, work };
    seen.current = { environmentId, epochs };
    const moved = previous.environmentId === environmentId && epochsMoved(previous.epochs, epochs);
    if (focused && !moved) return;
    if (settleTimer.current !== null) clearTimeout(settleTimer.current);
    settleTimer.current = null;
    if (!focused) return;
    settleTimer.current = setTimeout(() => {
      settleTimer.current = null;
      void refreshRef.current();
    }, OVERVIEW_CHANGE_SETTLE_MS);
  }, [environmentId, factory, work, focused]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the pending settle timer on unmount
  useEffect(
    () => () => {
      if (settleTimer.current !== null) clearTimeout(settleTimer.current);
    },
    [],
  );

  return {
    overview,
    /** The last read failed; what is shown, if anything, is what an earlier read answered. */
    failed,
    refreshing,
    refresh: () => void refreshRef.current(),
  };
}

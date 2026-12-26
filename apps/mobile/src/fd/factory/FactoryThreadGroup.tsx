import { useAtomValue } from "@effect/atom-react";
import {
  factoryGroupedThreadLabel,
  type FactoryGroupedThreadLabel,
  factoryScheduledRunCount,
  factoryThreadGroupCount,
  factoryThreadGroupShownCount,
  type FactoryGroupedThread,
  type FactoryThreadGroup,
  factoryThreadStatus,
} from "@t3tools/client-runtime/fd/factory";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Equal from "effect/Equal";
import * as Atom from "effect/reactivity/Atom";
import { useGT, useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { useThreadShell } from "../../state/entities";
import { factoryFleetRowsAtom } from "./state";
import type { FactoryThreadSignal } from "./threadRowStatus";
import {
  useFactoryGroupedThreadLabel,
  useFactoryThreadGroup,
  useFactoryThreadGroupOpen,
} from "./threadGroups";

type OnSelect = (thread: EnvironmentThreadShell) => void;

/** One value per thread, so a row re-renders only when its own word or tone changes. */
const signalFamily = Atom.family((environmentId: EnvironmentId) =>
  Atom.family((threadId: ThreadId) =>
    Atom.make((get) =>
      factoryThreadStatus(get(factoryFleetRowsAtom), { environmentId, threadId }),
    ).pipe(
      Atom.withEquality(Equal.equals),
      Atom.withLabel(`factory:thread-status:${environmentId}:${threadId}`),
    ),
  ),
);

/** The delivery's word for a thread's row; see `factoryThreadStatus`. */
export function useFactoryThreadSignal(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): FactoryThreadSignal | null {
  return useAtomValue(signalFamily(environmentId)(threadId));
}

function GroupedRow({
  group,
  thread,
  active,
  onSelect,
}: {
  readonly group: FactoryThreadGroup;
  readonly thread: FactoryGroupedThread;
  readonly active: boolean;
  readonly onSelect: OnSelect;
}) {
  const gt = useGT();
  const messages = useMessages();
  const shell = useThreadShell({ environmentId: group.environmentId, threadId: thread.threadId });
  const label = factoryGroupedThreadLabel(thread.label, messages);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={thread.waitsOnOwner ? `${label}, ${gt`Waiting for you`}` : label}
      accessibilityState={{ selected: active, disabled: shell === null }}
      disabled={shell === null}
      onPress={() => {
        if (shell !== null) onSelect(shell);
      }}
      className={cn(
        "min-h-9 flex-row items-center gap-2 pr-4 pl-10 active:bg-row-hover",
        active && "bg-row-hover",
      )}
    >
      <Text className="min-w-0 flex-1 text-xs text-foreground-muted" numberOfLines={1}>
        {label}
      </Text>
      {thread.waitsOnOwner ? (
        <SymbolView
          name="exclamationmark.circle"
          size={14}
          tintColorClassName="accent-adaptive-amber-700-300"
        />
      ) : null}
    </Pressable>
  );
}

function Group({
  group,
  onSelect,
}: {
  readonly group: FactoryThreadGroup;
  readonly onSelect: OnSelect;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { open, held, openThreadId, toggle } = useFactoryThreadGroupOpen(group);
  const shown = factoryThreadGroupShownCount(group);
  const scheduled = group.kind === "scheduledTask";
  const count = scheduled
    ? factoryScheduledRunCount(shown, messages)
    : factoryThreadGroupCount(shown, messages);
  const label = scheduled
    ? open
      ? gt`Hide earlier runs of this scheduled task (${{ runs: count }})`
      : gt`Show earlier runs of this scheduled task (${{ runs: count }})`
    : open
      ? gt`Hide ${{ count }} under this delivery`
      : gt`Show ${{ count }} under this delivery`;
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open, disabled: held }}
        accessibilityLabel={label}
        onPress={held ? undefined : toggle}
        className="min-h-8 flex-row items-center gap-1.5 pr-4 pl-10 active:bg-row-hover"
      >
        <SymbolView
          name="chevron.right"
          size={10}
          tintColorClassName="accent-foreground-muted"
          type="monochrome"
          style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }}
        />
        <Text className="text-xs text-foreground-muted">{count}</Text>
      </Pressable>
      {open
        ? group.threads.map((thread) => (
            <GroupedRow
              key={thread.threadId}
              group={group}
              thread={thread}
              active={thread.threadId === openThreadId}
              onSelect={onSelect}
            />
          ))
        : null}
    </View>
  );
}

/** Under a grouped thread's row where search lists it on its own: who reviewed what. */
function GroupedLabel({ label }: { readonly label: FactoryGroupedThreadLabel }) {
  const messages = useMessages();
  return (
    <Text className="pr-4 pb-2 pl-10 text-xs text-foreground-muted" numberOfLines={1}>
      {factoryGroupedThreadLabel(label, messages)}
    </Text>
  );
}

/**
 * The disclosure under a delivery's author row and, while open, the delivery's other threads; under
 * one of those threads, listed on its own by a search, its label.
 */
export function FactoryThreadGroupRows({
  environmentId,
  threadId,
  onSelect,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly onSelect: OnSelect;
}) {
  const group = useFactoryThreadGroup({ environmentId, threadId });
  const label = useFactoryGroupedThreadLabel({ environmentId, threadId });
  if (group !== null) return <Group group={group} onSelect={onSelect} />;
  return label === null ? null : <GroupedLabel label={label} />;
}

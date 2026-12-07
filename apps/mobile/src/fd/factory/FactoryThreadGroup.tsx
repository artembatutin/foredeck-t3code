import {
  factoryGroupedThreadLabel,
  factoryThreadGroupCount,
  type FactoryGroupedThread,
  type FactoryThreadGroup,
} from "@t3tools/client-runtime/fd/factory";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useThreadShell } from "../../state/entities";
import { useFactoryThreadGroup, useFactoryThreadGroupOpen } from "./threadGroups";

type OnSelect = (thread: EnvironmentThreadShell) => void;

function GroupedRow({
  group,
  thread,
  onSelect,
}: {
  readonly group: FactoryThreadGroup;
  readonly thread: FactoryGroupedThread;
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
      disabled={shell === null}
      onPress={() => {
        if (shell !== null) onSelect(shell);
      }}
      className="min-h-9 flex-row items-center gap-2 pr-4 pl-10 active:bg-row-hover"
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
  const { open, held, toggle } = useFactoryThreadGroupOpen(group);
  const count = factoryThreadGroupCount(group.threads.length, messages);
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open, disabled: held }}
        accessibilityLabel={
          open
            ? gt`Hide ${{ count }} under this delivery`
            : gt`Show ${{ count }} under this delivery`
        }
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
            <GroupedRow key={thread.threadId} group={group} thread={thread} onSelect={onSelect} />
          ))
        : null}
    </View>
  );
}

/** The disclosure under a delivery's author row and, while open, the delivery's other threads. */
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
  return group === null ? null : <Group group={group} onSelect={onSelect} />;
}

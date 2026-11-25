import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { isAssistantThread } from "@t3tools/shared/fd/assistant";
import { useNavigation } from "@react-navigation/native";
import { Pressable } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { assistantOverviewAtom } from "./state";
import { assistantThreadRow } from "./threadRow";

const counted = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;

/** Above the assistant thread's feed: the way to its ideas and assignments. Nothing elsewhere. */
export function AssistantThreadRow(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
}) {
  if (!isAssistantThread(props.threadId)) return null;
  return <Row {...props} />;
}

function Row(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
}) {
  const { environmentId } = props;
  const navigation = useNavigation();
  // Counts come from what the Assistant page last read; the row itself reads nothing.
  const row = assistantThreadRow(
    useAtomValue(assistantOverviewAtom(environmentId)),
    props.threadId,
    props.projectId,
  );
  const counts =
    row.counts === null
      ? null
      : [
          counted(row.counts.ideas, "idea", "ideas"),
          counted(row.counts.assignments, "assignment", "assignments"),
        ].join(" · ");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={["Ideas and assignments", counts].filter(Boolean).join(", ")}
      className="min-h-11 flex-row items-center gap-2 px-4 py-1 active:opacity-70"
      onPress={() =>
        navigation.navigate("Assistant", {
          environmentId,
          ...(row.projectId === null ? {} : { projectId: row.projectId }),
        })
      }
    >
      <SymbolView
        name={{ ios: "lightbulb", android: "psychology" }}
        size={15}
        tintColorClassName="accent-icon-muted"
      />
      <Text
        textRole="footnote"
        className="min-w-0 flex-1 font-t3-medium text-foreground-muted"
        numberOfLines={1}
      >
        Ideas and assignments
        {counts ? <Text className="font-sans text-foreground-tertiary"> · {counts}</Text> : null}
      </Text>
      <SymbolView name="chevron.right" size={12} tintColorClassName="accent-chevron" />
    </Pressable>
  );
}

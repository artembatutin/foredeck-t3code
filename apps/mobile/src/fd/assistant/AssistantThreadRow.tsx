import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { isAssistantThread } from "@t3tools/shared/fd/assistant";
import { useNavigation } from "@react-navigation/native";
import { T, part, plural, useGT } from "gt-react-native";
import { Pressable } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { assistantOverviewAtom } from "./state";
import { assistantThreadRow } from "./threadRow";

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
  const gt = useGT();
  const navigation = useNavigation();
  // Counts come from what the Assistant page last read; the row itself reads nothing.
  const row = assistantThreadRow(
    useAtomValue(assistantOverviewAtom(environmentId)),
    props.threadId,
    props.projectId,
  );
  const ideas = row.counts?.ideas ?? 0;
  const assignments = row.counts?.assignments ?? 0;
  const counts =
    row.counts === null
      ? null
      : gt`${plural({ ideas }, { one: part`${{ ideas }} idea`, other: part`${{ ideas }} ideas` })} · ${plural({ assignments }, { one: part`${{ assignments }} assignment`, other: part`${{ assignments }} assignments` })}`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        row.counts === null
          ? gt`Ideas and assignments`
          : gt`Ideas and assignments, ${plural({ ideas }, { one: part`${{ ideas }} idea`, other: part`${{ ideas }} ideas` })} · ${plural({ assignments }, { one: part`${{ assignments }} assignment`, other: part`${{ assignments }} assignments` })}`
      }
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
        <T>Ideas and assignments</T>
        {counts ? <Text className="font-sans text-foreground-tertiary"> · {counts}</Text> : null}
      </Text>
      <SymbolView name="chevron.right" size={12} tintColorClassName="accent-chevron" />
    </Pressable>
  );
}

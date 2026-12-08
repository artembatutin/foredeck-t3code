import { workItemOwningProject } from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { Alert, Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Menu } from "../../components/ui/Menu";
import { useThreadShells } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { STATUS_LABELS, STATUS_SYMBOLS, workCommandError } from "./shared";
import { ThreadProposalRow } from "./ThreadProposalRow";
import { useWorkReadable, useWorkWritable, workCommands, workEnvironment } from "./state";

/**
 * The Work items linked to a thread, above its feed, with a way to link another where the
 * thread's project has a Work source, and the thread's open proposal; nothing without Work access.
 */
export function LinkedWorkRow(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const readable = useWorkReadable(props.environmentId);
  if (!readable) return null;
  return (
    <>
      <LinkedWorkItems {...props} />
      <ThreadProposalRow {...props} />
    </>
  );
}

function LinkedWorkItems(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const navigation = useNavigation();
  const gt = useGT();
  const m = useMessages();
  const query = useEnvironmentQuery(
    workEnvironment.links({
      environmentId: props.environmentId,
      input: { threadId: props.threadId },
    }),
  );
  const setLink = useAtomCommand(workCommands.setLink);
  const canWrite = useWorkWritable(props.environmentId, workCommands.setLink, "links");
  const links = query.data?.links ?? [];
  const projectId = useThreadShells().find(
    (shell) => shell.environmentId === props.environmentId && shell.id === props.threadId,
  )?.projectId;
  // Disconnected sources too: a link outlives its source's connection, and still names its project.
  const sourcesQuery = useEnvironmentQuery(
    links.length === 0 && !canWrite
      ? null
      : workEnvironment.sources({
          environmentId: props.environmentId,
          input: { includeDisconnected: true },
        }),
  );
  const sources = sourcesQuery.data?.sources ?? [];
  const sourcesRead = sourcesQuery.data !== null || sourcesQuery.error !== null;
  const linkable =
    canWrite &&
    projectId !== undefined &&
    sources.some((source) => source.projectId === projectId && source.state === "active");
  if (links.length === 0 && !linkable) return null;
  const unlink = (link: (typeof links)[number]) =>
    Alert.alert(
      gt`Unlink ${{ key: link.snapshot.key }}?`,
      gt`The item and the thread both stay; only the link between them is removed.`,
      [
        { text: gt`Keep link`, style: "cancel" },
        {
          text: gt`Unlink`,
          style: "destructive",
          onPress: async () => {
            const result = await setLink({
              environmentId: props.environmentId,
              input: { ref: link.ref, threadId: props.threadId, action: "unlink" },
            });
            if (result._tag !== "Success") {
              Alert.alert(
                gt`Couldn't unlink ${{ key: link.snapshot.key }}`,
                workCommandError(result),
              );
            }
          },
        },
      ],
    );
  return (
    <View className="flex-row flex-wrap gap-2 px-4 py-1">
      {links.map((link) => {
        const projectId = workItemOwningProject(sources, link.ref);
        const note =
          projectId === undefined && sourcesRead
            ? gt`Project unavailable`
            : m(STATUS_LABELS[link.snapshot.status]);
        return (
          <Menu
            key={`${link.ref.sourceId}:${link.ref.itemId}`}
            accessibilityLabel={gt`Work item ${{ key: link.snapshot.key }}`}
            shouldOpenOnLongPress
            actions={
              canWrite
                ? [{ id: "unlink", title: gt`Unlink`, attributes: { destructive: true } }]
                : []
            }
            onPressAction={({ nativeEvent }) => {
              if (nativeEvent.event === "unlink") unlink(link);
            }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Work item ${{ key: link.snapshot.key }}, ${{ note }}`}
              disabled={projectId === undefined}
              hitSlop={8}
              className="h-7 max-w-full flex-row items-center gap-1.5 rounded-full bg-subtle px-2.5 active:opacity-70"
              onPress={() => {
                if (projectId === undefined) return;
                navigation.navigate("WorkItem", {
                  environmentId: props.environmentId,
                  projectId,
                  sourceId: link.ref.sourceId,
                  itemId: link.ref.itemId,
                });
              }}
            >
              <SymbolView
                name={STATUS_SYMBOLS[link.snapshot.status].icon}
                size={13}
                tintColorClassName={STATUS_SYMBOLS[link.snapshot.status].tint}
              />
              <Text
                className="shrink text-xs font-t3-medium text-foreground-muted"
                numberOfLines={1}
              >
                {link.snapshot.key}
                <Text className="text-foreground-tertiary"> · {note}</Text>
              </Text>
            </Pressable>
          </Menu>
        );
      })}
      {linkable && projectId !== undefined ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Link a Work item`}
          hitSlop={8}
          className="h-7 flex-row items-center gap-1 rounded-full bg-subtle px-2.5 active:opacity-70"
          onPress={() =>
            navigation.navigate("WorkLinkItem", {
              environmentId: props.environmentId,
              projectId,
              threadId: props.threadId,
            })
          }
        >
          <SymbolView name="plus" size={12} tintColorClassName="accent-icon-muted" />
          <Text className="text-xs font-t3-medium text-foreground-muted">
            {links.length === 0
              ? gt`Link Work item`
              : gt({ context: "verb, links a Work item to the thread" })`Link`}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

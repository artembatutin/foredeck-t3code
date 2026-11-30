import {
  changedSinceLink,
  linkPrompts,
  mergeComposerText,
  refreshWork,
  RUN_STATE_LABELS,
  runStateOf,
  workItemReferenceText,
  workSentryFactsText,
  workStatusInput,
  workStatusUndo,
  workUndoMessage,
  type WorkWriteOutcome,
  workWriteOutcome,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import type {
  WorkItemDetail,
  WorkNativeStatus,
  WorkPriority,
  WorkSetStatusInput,
  WorkSourceKind,
  WorkThreadLink,
} from "@t3tools/contracts/fd/work-management";
import {
  StackActions,
  type StaticScreenProps,
  useFocusEffect,
  useNavigation,
} from "@react-navigation/native";
import { type ComponentType, useCallback, useState } from "react";
import { Alert, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { StatusPill } from "../../components/StatusPill";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import type { AppBarMenuItem } from "../../components/ui/AppBar.types";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListSection } from "../../components/ui/ListSection";
import { Menu } from "../../components/ui/Menu";
import { Notice } from "../../components/ui/Notice";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { RowPressable } from "../../components/ui/RowPressable";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { useMarkdownPreviewStyles } from "../../features/files/FileMarkdownPreview";
import { useOpenWorkspaceDetail } from "../../features/layout/useOpenWorkspaceDetail";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { relativeTime } from "../../lib/time";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { useThreadShells } from "../../state/entities";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  createNewTaskDraft,
  getComposerDraftSnapshot,
  setComposerDraftText,
  waitForComposerDraftsLoaded,
} from "../../state/use-composer-drafts";
import { parseStatusActionId, statusActionId } from "./actions";
import { MenuRow, Rows, STATUS_LABELS, STATUS_SYMBOLS } from "./shared";
import { useWorkItem, useWorkWritable, workCommands, type WorkItemParams } from "./state";
import { useOpenWorkThread } from "./useOpenWorkThread";
import type { WorkEditField } from "./WorkEditSheet";

export type { WorkItemParams };

/**
 * A section another feature adds to the item screen, below its linked threads. The app's Stack
 * passes it in when registering the screen, so Work never imports the feature.
 */
type WorkItemSection = ComponentType<{
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly item: WorkItemDetail;
}>;

const SOURCE_NAMES: Record<WorkSourceKind, string> = {
  markdown: "source",
  github: "GitHub",
  jira: "Jira",
  sentry: "Sentry",
  "code-quality": "SonarQube",
};

const PRIORITIES: ReadonlyArray<{ readonly value: WorkPriority | "none"; readonly label: string }> =
  [
    { value: "high", label: "High" },
    { value: "medium", label: "Medium" },
    { value: "low", label: "Low" },
    { value: "none", label: "No priority" },
  ];

/** One Work item: its fields, its threads, its description and its comments. */
export function WorkItemScreen({
  route,
  itemSection,
}: StaticScreenProps<WorkItemParams> & { readonly itemSection?: WorkItemSection | undefined }) {
  const navigation = useNavigation();
  const environmentId = route.params.environmentId;
  const { ref, query, item } = useWorkItem(route.params);
  const requestRefresh = useAtomCommand(workCommands.refresh);
  const refreshQuery = query.refresh;
  const sourceId = ref?.sourceId;
  // Pull to refresh drops the server's cached copy of this source; the refresh subscription
  // then reads again.
  const refresh = useCallback(
    () =>
      void refreshWork({
        requestServerRefresh: () =>
          requestRefresh({
            environmentId,
            input: sourceId === undefined ? {} : { sourceId },
          }),
        refreshQueries: refreshQuery,
      }),
    [environmentId, refreshQuery, requestRefresh, sourceId],
  );
  useFocusEffect(
    useCallback(() => {
      refreshQuery();
    }, [refreshQuery]),
  );

  if (ref === undefined || item === null) {
    return (
      <View className="flex-1 bg-screen">
        <AppBar title="Work item" onBack={() => navigation.goBack()} />
        <ScreenContent surface="screen">
          <View className="flex-1 justify-center">
            {ref === undefined ? (
              <EmptyState
                variant="plain"
                title="Work item not found"
                detail="This link does not name a Work item."
                actionLabel="Open Work"
                onAction={() => navigation.navigate("WorkList", {})}
              />
            ) : query.error === null ? (
              <AppActivityIndicator
                colorClassName="accent-icon"
                accessibilityLabel="Loading work item"
              />
            ) : (
              <EmptyState
                variant="plain"
                title="Couldn't load this item"
                detail={query.error}
                actionLabel="Try again"
                onAction={refreshQuery}
              />
            )}
          </View>
        </ScreenContent>
      </View>
    );
  }
  return (
    <LoadedItem
      key={`${ref.sourceId}:${ref.itemId}`}
      environmentId={environmentId}
      projectId={route.params.projectId}
      item={item}
      itemSection={itemSection}
      refreshing={query.isPending}
      onReload={refreshQuery}
      onRefresh={refresh}
    />
  );
}

interface StatusNotice {
  readonly message: string;
  readonly undo: WorkSetStatusInput | null;
}

function LoadedItem({
  environmentId,
  projectId,
  item,
  itemSection: ItemSection,
  refreshing,
  onReload,
  onRefresh,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  item: WorkItemDetail;
  itemSection: WorkItemSection | undefined;
  refreshing: boolean;
  onReload: () => void;
  onRefresh: () => void;
}) {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const openThread = useOpenWorkThread();
  const openDetail = useOpenWorkspaceDetail();
  const shells = useThreadShells();
  const markdownStyles = useMarkdownPreviewStyles();
  const setStatus = useAtomCommand(workCommands.setStatus);
  const updateItem = useAtomCommand(workCommands.updateItem);
  const setLink = useAtomCommand(workCommands.setLink);
  const canWrite = useWorkWritable(environmentId, workCommands.updateItem, "items.write");
  const canComment =
    useWorkWritable(environmentId, workCommands.comment, "comments") &&
    item.invalid === null &&
    item.capabilities.comments === "add";
  const canLink = useWorkWritable(environmentId, workCommands.setLink, "links");
  const canStart = useWorkWritable(environmentId, workCommands.startThread, "threads.start");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<StatusNotice | null>(null);
  const writable = canWrite && item.invalid === null;
  const can = (field: WorkItemDetail["capabilities"]["fields"][number]) =>
    writable && item.capabilities.fields.includes(field);
  const params = {
    environmentId,
    projectId,
    sourceId: item.ref.sourceId,
    itemId: item.ref.itemId,
  };
  const edit = (field: WorkEditField) => navigation.navigate("WorkEdit", { ...params, field });

  const shellById = new Map(
    shells
      .filter((shell) => shell.environmentId === environmentId)
      .map((shell) => [shell.id, shell] as const),
  );
  const openLink = item.links.find((link) => {
    const state = runStateOf(shellById.get(link.threadId));
    return state === "working" || state === "needs-input" || state === "idle";
  });

  /** Shows a write's outcome; a stale write reloads the item so the owner sees why. */
  const report = <A,>(outcome: WorkWriteOutcome<A>): WorkWriteOutcome<A> => {
    if (outcome._tag === "failed") setError(outcome.message);
    else if (outcome._tag === "stale") {
      setError(`${item.key} changed since it was loaded. It has been reloaded; try again.`);
      onReload();
    } else setError(null);
    return outcome;
  };

  const runUndo = async (input: WorkSetStatusInput) => {
    setNotice(null);
    const message = workUndoMessage(
      item.key,
      workWriteOutcome(await setStatus({ environmentId, input })),
    );
    if (message !== null) setError(message);
  };

  /**
   * Changes status guarded by the revision on screen and offers an Undo guarded by the revision
   * the change produced, so it cannot overwrite a later change by anyone else.
   */
  const changeStatus = async (
    change: { readonly status: WorkNativeStatus } | { readonly transitionId: string },
    message?: string,
  ) => {
    setNotice(null);
    const before = item;
    const outcome = report(
      workWriteOutcome(await setStatus({ environmentId, input: workStatusInput(before, change) })),
    );
    if (outcome._tag === "candidates") {
      // An ambiguous Jira status answers with the transitions that reach it.
      Alert.alert("Choose a transition", undefined, [
        ...outcome.candidates
          .filter((candidate) => !candidate.requiresFields)
          .map((candidate) => ({
            text: candidate.name,
            onPress: () => void changeStatus({ transitionId: candidate.id }, message),
          })),
        { text: "Cancel", style: "cancel" as const },
      ]);
      return;
    }
    if (outcome._tag !== "success") return;
    setNotice({
      message:
        message ??
        `${item.key} is now ${outcome.value.nativeStatus?.name ?? STATUS_LABELS[outcome.value.status]}`,
      undo: workStatusUndo(before, outcome.value),
    });
  };

  const confirmStatus = (status: WorkNativeStatus) => {
    if (status !== "cancelled") return void changeStatus({ status });
    Alert.alert(`Cancel ${item.key}?`, "It stays in the source as cancelled.", [
      { text: "Keep item", style: "cancel" },
      { text: "Cancel item", style: "destructive", onPress: () => void changeStatus({ status }) },
    ]);
  };

  const confirmUnlink = (link: WorkThreadLink, title: string) =>
    Alert.alert(
      `Unlink “${title}”?`,
      "The item and the thread both stay; only the link between them is removed.",
      [
        { text: "Keep link", style: "cancel" },
        {
          text: "Unlink",
          style: "destructive",
          onPress: async () =>
            void report(
              workWriteOutcome(
                await setLink({
                  environmentId,
                  input: { ref: item.ref, threadId: link.threadId, action: "unlink" },
                }),
              ),
            ),
        },
      ],
    );

  /** Adds the item to a new task draft in its project, keeping the draft for the owner to send. */
  const attachToDraft = async () => {
    await waitForComposerDraftsLoaded();
    const draftKey = createNewTaskDraft({ environmentId, projectId });
    setComposerDraftText(
      draftKey,
      mergeComposerText(getComposerDraftSnapshot(draftKey).text, workItemReferenceText(item)),
    );
    openDetail({ name: "Thread", params: { draft: { draftId: draftKey, title: item.key } } });
  };

  /** Adds what changed to the thread's draft, keeping anything the owner already typed. */
  const sendUpdate = async (threadId: ThreadId) => {
    await waitForComposerDraftsLoaded();
    const draftKey = scopedThreadKey(environmentId, threadId);
    setComposerDraftText(
      draftKey,
      mergeComposerText(
        getComposerDraftSnapshot(draftKey).text,
        `${item.key} changed since this thread started. ${workItemReferenceText(item)}`,
      ),
    );
    openThread(environmentId, threadId);
  };

  const statusLabel = item.nativeStatus?.name ?? STATUS_LABELS[item.status];
  const statusActions =
    item.capabilities.transitions && item.transitions.length > 0
      ? item.transitions.map((transition) => ({
          id: statusActionId({ transitionId: transition.id }),
          title: `${transition.name} → ${transition.toName}`,
          attributes: { disabled: transition.requiresFields },
        }))
      : item.capabilities.statuses
          // Accepting a SonarQube item takes a reason, which the web client asks for.
          .filter((status) => item.kind !== "code-quality" || status !== "cancelled")
          .map((status) => ({
            id: statusActionId({ status }),
            title: STATUS_LABELS[status],
            state: status === item.status ? ("on" as const) : ("off" as const),
          }));
  const priorityLabel =
    PRIORITIES.find((entry) => entry.value === (item.priority ?? "none"))?.label ?? "No priority";
  const url = item.url;

  const menuItems: ReadonlyArray<AppBarMenuItem> = [
    ...(canStart && openLink
      ? [
          {
            id: "start",
            title: "Start another thread",
            onPress: () => navigation.navigate("WorkStart", params),
          },
        ]
      : []),
    { id: "attach", title: "Attach to a new thread draft", onPress: () => void attachToDraft() },
    ...(canLink
      ? [
          {
            id: "link",
            title: "Link a thread",
            onPress: () => navigation.navigate("WorkLinkThread", params),
          },
        ]
      : []),
    ...(canComment
      ? [
          {
            id: "comment",
            title: "Add comment",
            onPress: () => navigation.navigate("WorkComment", params),
          },
        ]
      : []),
    ...(can("title") ? [{ id: "title", title: "Edit title", onPress: () => edit("title") }] : []),
    ...(url
      ? [
          {
            id: "open",
            title: `Open in ${SOURCE_NAMES[item.kind]}`,
            onPress: () => void tryOpenExternalUrl(url, "markdown-link"),
          },
        ]
      : []),
  ];

  const bodyEditable = can("body") && item.bodyFidelity === "exact" && !item.bodyTruncated;

  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={item.key}
        onBack={() => navigation.goBack()}
        menus={[{ title: "Item actions", icon: "ellipsis.circle", items: menuItems }]}
      />
      <ScreenContent surface="screen">
        <ScrollView
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={{
            padding: 16,
            gap: 20,
            paddingBottom: Math.max(insets.bottom, 18) + 18,
          }}
          keyboardShouldPersistTaps="handled"
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        >
          <View className="gap-2 px-1">
            <Text selectable className="text-xl leading-7 font-t3-bold text-foreground">
              {item.title}
            </Text>
            <View className="flex-row flex-wrap items-center gap-2">
              <StatusPill
                label={statusLabel}
                size="compact"
                pillClassName="bg-subtle"
                textClassName="text-foreground-secondary"
              />
              {item.blocked ? (
                <StatusPill
                  label="Blocked"
                  size="compact"
                  pillClassName="bg-warning"
                  textClassName="text-warning-foreground"
                />
              ) : null}
              {item.updatedAt ? (
                <Text className="text-xs text-foreground-tertiary">
                  Updated {relativeTime(item.updatedAt)} ago
                </Text>
              ) : null}
            </View>
            {item.sentry ? (
              <Text selectable className="text-xs text-foreground-muted">
                {workSentryFactsText(item, { firstSeen: true })}
              </Text>
            ) : null}
          </View>

          {item.invalid ? (
            <Notice
              icon="exclamationmark.triangle"
              message={`This item is read-only: ${item.invalid.message}`}
            />
          ) : null}
          {notice ? (
            <View className="flex-row items-center gap-3 rounded-2xl bg-grouped-card px-4 py-2">
              <Text className="min-w-0 flex-1 text-sm font-t3-medium text-foreground">
                {notice.message}
              </Text>
              {notice.undo !== null && canWrite ? (
                <Button
                  size="compact"
                  tone="text"
                  label="Undo"
                  onPress={() => void runUndo(notice.undo!)}
                />
              ) : null}
            </View>
          ) : null}
          {error ? <ErrorBanner message={error} /> : null}

          {openLink ? (
            <Button
              fullWidth
              tone="primary"
              icon="text.bubble"
              label="Continue thread"
              onPress={() => openThread(environmentId, openLink.threadId)}
            />
          ) : canStart ? (
            <Button
              fullWidth
              tone="primary"
              icon="play"
              label="Start thread"
              onPress={() => navigation.navigate("WorkStart", params)}
            />
          ) : null}

          <ListSection title="Details">
            <Rows>
              {writable && statusActions.length > 0 ? (
                <MenuRow
                  label="Status"
                  detail={statusLabel}
                  accessibilityLabel="Change status"
                  actions={statusActions}
                  onSelect={(event) => {
                    const choice = parseStatusActionId(event);
                    if (choice === null) return;
                    if ("transitionId" in choice) void changeStatus(choice);
                    else confirmStatus(choice.status);
                  }}
                />
              ) : (
                <ListRowLayout label="Status" detail={statusLabel} />
              )}
              {can("priority") ? (
                <MenuRow
                  label="Priority"
                  detail={priorityLabel}
                  accessibilityLabel="Change priority"
                  actions={PRIORITIES.map((entry) => ({
                    id: entry.value,
                    title: entry.label,
                    state:
                      entry.value === (item.priority ?? "none")
                        ? ("on" as const)
                        : ("off" as const),
                  }))}
                  onSelect={async (event) => {
                    const next = PRIORITIES.find((entry) => entry.value === event)?.value;
                    if (next === undefined || next === (item.priority ?? "none")) return;
                    report(
                      workWriteOutcome(
                        await updateItem({
                          environmentId,
                          input: { ref: item.ref, priority: next === "none" ? null : next },
                        }),
                      ),
                    );
                  }}
                />
              ) : item.priority ? (
                <ListRowLayout label="Priority" detail={priorityLabel} />
              ) : null}
              {can("assignee") ? (
                <ListRow
                  label="Assignee"
                  detail={item.assignee?.label ?? "Unassigned"}
                  onPress={() => edit("assignee")}
                />
              ) : item.assignee ? (
                <ListRowLayout label="Assignee" detail={item.assignee.label} />
              ) : null}
              {can("labels") ? (
                <ListRow
                  label="Labels"
                  description={item.labels.length === 0 ? "None" : item.labels.join(", ")}
                  onPress={() => edit("labels")}
                />
              ) : item.labels.length > 0 ? (
                <ListRowLayout label="Labels" description={item.labels.join(", ")} />
              ) : null}
              {can("parent") ? (
                <ListRow
                  label="Parent"
                  detail={item.parent ?? "None"}
                  onPress={() => edit("parent")}
                />
              ) : item.parent ? (
                <ListRowLayout label="Parent" detail={item.parent} />
              ) : null}
              {can("blockedBy") ? (
                <ListRow
                  label="Blocked by"
                  description={item.blockedBy.length === 0 ? "Nothing" : item.blockedBy.join(", ")}
                  onPress={() => edit("blockedBy")}
                />
              ) : item.blockedBy.length > 0 ? (
                <ListRowLayout label="Blocked by" description={item.blockedBy.join(", ")} />
              ) : null}
              {item.blocking.length > 0 ? (
                <ListRowLayout label="Blocking" description={item.blocking.join(", ")} />
              ) : null}
            </Rows>
          </ListSection>

          {item.links.length > 0 ? (
            <ListSection title="Linked threads">
              <Rows>
                {item.links.map((link) => {
                  const shell = shellById.get(link.threadId);
                  const title = shell?.title ?? "Thread";
                  const prompts = linkPrompts(link, item);
                  const changed = changedSinceLink(link, item);
                  const markDone =
                    writable && prompts.markDone && item.capabilities.statuses.includes("done");
                  const actions = [
                    ...(changed ? [{ id: "update", title: "Send update to thread" }] : []),
                    ...(writable && prompts.backToTodo
                      ? [{ id: "todo", title: `Move ${item.key} back to To do` }]
                      : []),
                    ...(markDone ? [{ id: "done", title: `Mark ${item.key} done` }] : []),
                    ...(canLink
                      ? [{ id: "unlink", title: "Unlink", attributes: { destructive: true } }]
                      : []),
                  ];
                  return (
                    <View key={link.threadId} className="flex-row items-center bg-grouped-card">
                      <RowPressable
                        accessibilityRole="button"
                        accessibilityLabel={`Open thread ${title}`}
                        className="min-w-0 flex-1"
                        onPress={() => openThread(environmentId, link.threadId)}
                      >
                        <ListRowLayout
                          label={title}
                          description={[
                            RUN_STATE_LABELS[runStateOf(shell)],
                            link.run ? `last run ${link.run.status}` : null,
                            changed ? "item changed since it started" : null,
                            markDone ? "ready to mark done" : null,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        />
                      </RowPressable>
                      {actions.length > 0 ? (
                        <Menu
                          title={`Actions for ${title}`}
                          actions={actions}
                          onPressAction={({ nativeEvent }) => {
                            if (nativeEvent.event === "update") void sendUpdate(link.threadId);
                            if (nativeEvent.event === "todo") {
                              void changeStatus({ status: "todo" }, `${item.key} is back to To do`);
                            }
                            if (nativeEvent.event === "done") {
                              void changeStatus({ status: "done" }, `${item.key} marked done`);
                            }
                            if (nativeEvent.event === "unlink") confirmUnlink(link, title);
                          }}
                        >
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={`Actions for ${title}`}
                            className="size-11 items-center justify-center active:opacity-60"
                          >
                            <SymbolView
                              name="ellipsis"
                              size={18}
                              tintColorClassName="accent-icon-muted"
                            />
                          </Pressable>
                        </Menu>
                      ) : null}
                    </View>
                  );
                })}
              </Rows>
            </ListSection>
          ) : null}

          {ItemSection ? (
            <ItemSection environmentId={environmentId} projectId={projectId} item={item} />
          ) : null}

          <ListSection
            title="Description"
            trailing={
              bodyEditable ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Edit description"
                  hitSlop={14}
                  className="px-2 active:opacity-60"
                  onPress={() => edit("body")}
                >
                  <Text className="text-sm font-t3-medium text-link">Edit</Text>
                </Pressable>
              ) : undefined
            }
            {...(item.bodyFidelity === "lossy"
              ? { footer: `Some content is only shown in ${SOURCE_NAMES[item.kind]}.` }
              : {})}
          >
            <View className="px-4 py-3">
              {item.body.trim().length === 0 ? (
                <Text className="text-sm text-foreground-muted">No description.</Text>
              ) : (
                <SelectableMarkdownText
                  markdown={item.body}
                  textStyle={markdownStyles.nativeTextStyle}
                  onLinkPress={(href) => void tryOpenExternalUrl(href, "markdown-link")}
                />
              )}
            </View>
          </ListSection>

          {item.children.length > 0 ? (
            <ListSection title="Sub-items">
              <Rows>
                {item.children.map((child) => (
                  <ListRow
                    key={child.itemId}
                    leading={
                      <SymbolView
                        name={STATUS_SYMBOLS[child.status].icon}
                        size={20}
                        tintColorClassName={STATUS_SYMBOLS[child.status].tint}
                      />
                    }
                    label={child.title}
                    description={`${child.key} · ${STATUS_LABELS[child.status]}`}
                    onPress={() =>
                      navigation.dispatch(
                        StackActions.push("WorkItem", { ...params, itemId: child.itemId }),
                      )
                    }
                  />
                ))}
              </Rows>
            </ListSection>
          ) : null}

          <ListSection
            title="Comments"
            {...(item.commentsTruncated ? { footer: "Older comments are not shown." } : {})}
          >
            <Rows>
              {item.comments.length === 0 ? (
                <View className="px-4 py-3">
                  <Text className="text-sm text-foreground-muted">No comments yet.</Text>
                </View>
              ) : null}
              {item.comments.map((comment) => (
                <View key={comment.id} className="gap-1 px-4 py-3">
                  <Text className="text-xs font-t3-medium text-foreground-muted">
                    {comment.author?.label ?? "Unknown"}
                    <Text className="font-sans text-foreground-tertiary">
                      {" "}
                      · {relativeTime(comment.createdAt)} ago
                    </Text>
                  </Text>
                  <SelectableMarkdownText
                    markdown={comment.body}
                    textStyle={markdownStyles.nativeTextStyle}
                    onLinkPress={(href) => void tryOpenExternalUrl(href, "markdown-link")}
                  />
                </View>
              ))}
              {canComment ? (
                <ListActionRow
                  icon="plus"
                  label="Add comment"
                  onPress={() => navigation.navigate("WorkComment", params)}
                />
              ) : null}
            </Rows>
          </ListSection>
        </ScrollView>
      </ScreenContent>
    </View>
  );
}

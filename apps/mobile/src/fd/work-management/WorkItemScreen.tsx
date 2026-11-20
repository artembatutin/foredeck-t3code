import { usesSharedCheckouts } from "@t3tools/client-runtime/fd/multirepo";
import {
  beginWorkDraft,
  changedSinceLink,
  defaultWorkWorkspace,
  editWorkDraft,
  linkPrompts,
  mergeComposerText,
  parseWorkItemRouteRef,
  rebaseWorkDraft,
  refreshWork,
  RUN_STATE_LABELS,
  runStateOf,
  settleWorkDraft,
  workBranchPreview,
  type WorkDraft,
  workDraftChanged,
  workDraftConflictReady,
  workDraftPatch,
  workItemReferenceText,
  workLinkCandidates,
  workStatusInput,
  workStatusUndo,
  workUndoMessage,
  type WorkWriteOutcome,
  workWriteOutcome,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import type {
  WorkItemDetail,
  WorkItemPatch,
  WorkItemSummary,
  WorkNativeStatus,
  WorkSetStatusInput,
  WorkThreadLink,
  WorkThreadMode,
} from "@t3tools/contracts/fd/work-management";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { type StaticScreenProps, useNavigation } from "@react-navigation/native";
import { msg, T, useGT, useMessages } from "gt-react-native";
import { type ComponentType, useCallback, useLayoutEffect, useMemo, useState } from "react";
import { ActivityIndicator, Alert, Linking, Pressable, ScrollView, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { EmptyState } from "../../components/ui/EmptyState";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { ListRow } from "../../components/ui/ListRow";
import { ListFilterMenu } from "../../features/layout/workspace/ListFilterMenu";
import { useOpenWorkspaceDetail } from "../../features/layout/useOpenWorkspaceDetail";
import { useMarkdownPreviewStyles } from "../../features/files/FileMarkdownPreview";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { relativeTime } from "../../lib/time";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import {
  createNewTaskDraft,
  getComposerDraftSnapshot,
  setComposerDraftText,
  waitForComposerDraftsLoaded,
} from "../../state/use-composer-drafts";
import { useProject, useServerConfigs, useThreadShells } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { mobileStartInput, parseStatusActionId, statusActionId } from "./actions";
import {
  AssigneeEditor,
  PRIORITY_LABELS,
  PriorityControl,
  RelationshipEditor,
} from "./WorkItemFields";
import { Action, Chip, SectionTitle, STATUS_LABELS, STATUS_SYMBOLS } from "./shared";
import { useWorkWritable, workCommands, workEnvironment } from "./state";
import { useOpenWorkThread } from "./useOpenWorkThread";

export type WorkItemParams = {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly sourceId: string;
  readonly itemId: string;
};

const MODES: ReadonlyArray<{ readonly value: WorkThreadMode; readonly label: string }> = [
  { value: "implement", label: msg("Implement", { $context: "work thread mode" }) },
  { value: "plan", label: msg("Plan", { $context: "work thread mode" }) },
  { value: "scope", label: msg("Scope", { $context: "work thread mode" }) },
];

/**
 * A section another feature adds to the item screen, below its linked threads. The app's Stack
 * passes it in when registering the screen, so Work never imports the feature.
 */
type WorkItemSection = ComponentType<{
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly item: WorkItemDetail;
}>;

/** One Work item: status, description, comments, linked threads and starting a thread. */
export function WorkItemScreen({
  route,
  itemSection,
}: StaticScreenProps<WorkItemParams> & { readonly itemSection?: WorkItemSection | undefined }) {
  const navigation = useNavigation();
  const gt = useGT();
  const ref = parseWorkItemRouteRef(route.params);
  const environmentId = route.params.environmentId;
  const query = useEnvironmentQuery(
    ref === undefined ? null : workEnvironment.detail({ environmentId, input: { ref } }),
  );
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
  const item = query.data;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the native stack header title on the loaded item's key
  useLayoutEffect(() => {
    navigation.setOptions({ title: item?.key ?? gt("Work item") });
  }, [gt, item?.key, navigation]);

  if (ref === undefined) {
    return (
      <View className="flex-1 justify-center bg-screen">
        <EmptyState
          variant="plain"
          title={gt("Work item not found")}
          detail={gt("This link does not name a Work item.")}
        />
      </View>
    );
  }
  if (item === null) {
    return (
      <View className="flex-1 justify-center bg-screen">
        {query.error === null ? (
          <ActivityIndicator
            colorClassName="accent-icon"
            accessibilityLabel={gt("Loading work item")}
          />
        ) : (
          <EmptyState
            variant="plain"
            title={gt("Couldn't load this item")}
            detail={query.error}
            actionLabel={gt("Try again")}
            onAction={refreshQuery}
          />
        )}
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

interface Notice {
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
  const gt = useGT();
  const m = useMessages();
  const linkedThreadDescription = (state: string, lastRun: string | null, changed: boolean) => {
    if (lastRun !== null && changed) {
      return gt("{state} · last run {lastRun} · requirements changed since the thread started", {
        state,
        lastRun,
      });
    }
    if (lastRun !== null) return gt("{state} · last run {lastRun}", { state, lastRun });
    if (changed) return gt("{state} · requirements changed since the thread started", { state });
    return state;
  };
  const openThread = useOpenWorkThread();
  const openDetail = useOpenWorkspaceDetail();
  const shells = useThreadShells();
  const markdownStyles = useMarkdownPreviewStyles();
  const setStatus = useAtomCommand(workCommands.setStatus);
  const updateItem = useAtomCommand(workCommands.updateItem);
  const setLink = useAtomCommand(workCommands.setLink);
  const start = useAtomCommand(workCommands.startThread);
  const canWrite = useWorkWritable(environmentId, workCommands.updateItem, "items.write");
  const canComment = useWorkWritable(environmentId, workCommands.comment, "comments");
  const canLink = useWorkWritable(environmentId, workCommands.setLink, "links");
  const canStart = useWorkWritable(environmentId, workCommands.startThread, "threads.start");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [titleDraft, setTitleDraft] = useState<WorkDraft | null>(null);
  const [bodyDraft, setBodyDraft] = useState<WorkDraft | null>(null);
  const [linking, setLinking] = useState(false);
  const [assigning, setAssigning] = useState(false);
  const writable = canWrite && item.invalid === null;
  const can = (field: WorkItemDetail["capabilities"]["fields"][number]) =>
    writable && item.capabilities.fields.includes(field);

  const project = useProject({ environmentId, projectId });
  const serverConfigs = useServerConfigs();
  const sharedCheckouts = usesSharedCheckouts(project ?? undefined);
  const defaultWorkspace = useMemo(() => {
    const settings = serverConfigs.get(environmentId)?.settings;
    if (settings === undefined || project === null) return "root" as const;
    return defaultWorkWorkspace({
      defaultThreadEnvMode: resolveProjectSettings(settings, project.id, project).settings
        .defaultThreadEnvMode,
      sharedCheckouts,
    });
  }, [environmentId, project, serverConfigs, sharedCheckouts]);
  const [workspaceChoice, setWorkspaceChoice] = useState<"root" | "worktree" | null>(null);
  const workspace = sharedCheckouts ? "root" : (workspaceChoice ?? defaultWorkspace);

  const shellById = useMemo(
    () =>
      new Map(
        shells
          .filter((shell) => shell.environmentId === environmentId)
          .map((shell) => [shell.id, shell] as const),
      ),
    [environmentId, shells],
  );
  const openLink = item.links.find((link) => {
    const state = runStateOf(shellById.get(link.threadId));
    return state === "working" || state === "needs-input" || state === "idle";
  });

  /** Shows a write's outcome; a stale write reloads the item so the owner sees why. */
  const report = <A,>(outcome: WorkWriteOutcome<A>): WorkWriteOutcome<A> => {
    if (outcome._tag === "failed") setError(outcome.message);
    else if (outcome._tag === "stale") {
      setError(
        gt("{key} changed since it was loaded. It has been reloaded; try again.", {
          key: item.key,
        }),
      );
      onReload();
    } else setError(null);
    return outcome;
  };

  /** A field write; stale reloads the item through `report`. */
  const update = async (patch: Omit<WorkItemPatch, "ref">) =>
    report(
      workWriteOutcome(await updateItem({ environmentId, input: { ref: item.ref, ...patch } })),
    );

  const runUndo = async (input: WorkSetStatusInput) => {
    setNotice(null);
    const message = workUndoMessage(
      item.key,
      workWriteOutcome(await setStatus({ environmentId, input })),
      m,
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
      Alert.alert(gt("Choose a transition"), undefined, [
        ...outcome.candidates
          .filter((candidate) => !candidate.requiresFields)
          .map((candidate) => ({
            text: candidate.name,
            onPress: () => void changeStatus({ transitionId: candidate.id }, message),
          })),
        { text: gt("Cancel"), style: "cancel" as const },
      ]);
      return;
    }
    if (outcome._tag !== "success") return;
    setNotice({
      message:
        message ??
        `${item.key}: ${outcome.value.nativeStatus?.name ?? m(STATUS_LABELS[outcome.value.status])}`,
      undo: workStatusUndo(before, outcome.value),
    });
  };

  const confirmStatus = (status: WorkNativeStatus) => {
    if (status !== "cancelled") return void changeStatus({ status });
    Alert.alert(
      gt("Cancel {key}?", { key: item.key }),
      gt("It stays in the source as cancelled."),
      [
        { text: gt("Keep", { $context: "keeps a work item open" }), style: "cancel" },
        {
          text: gt("Cancel item"),
          style: "destructive",
          onPress: () => void changeStatus({ status }),
        },
      ],
    );
  };

  const saveDraft = async (
    draft: WorkDraft,
    setDraft: (next: (current: WorkDraft | null) => WorkDraft | null) => void,
  ) => {
    if (!workDraftChanged(draft, item)) return setDraft(() => null);
    const outcome = workWriteOutcome(
      await updateItem({ environmentId, input: workDraftPatch(item.ref, draft) }),
    );
    if (outcome._tag === "failed") setError(outcome.message);
    else setError(null);
    if (outcome._tag === "stale") onReload();
    setDraft((current) => {
      if (current === null) return null;
      if (outcome._tag === "success" && current.value !== draft.value) {
        return rebaseWorkDraft(current, outcome.value.revision);
      }
      return settleWorkDraft(current, outcome);
    });
  };

  const startThread = async (mode: WorkThreadMode, force: boolean) => {
    setError(null);
    const result = await start({
      environmentId,
      input: mobileStartInput({ ref: item.ref, mode, workspace, force }),
    });
    const outcome = report(workWriteOutcome(result));
    if (outcome._tag === "success") openThread(environmentId, outcome.value.threadId);
  };

  const changeLink = async (threadId: ThreadId, action: "link" | "unlink") => {
    const outcome = report(
      workWriteOutcome(
        await setLink({ environmentId, input: { ref: item.ref, threadId, action } }),
      ),
    );
    if (outcome._tag === "success" && action === "link") setLinking(false);
  };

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
  const sendUpdate = async (link: WorkThreadLink) => {
    await waitForComposerDraftsLoaded();
    const draftKey = scopedThreadKey(environmentId, link.threadId);
    setComposerDraftText(
      draftKey,
      mergeComposerText(
        getComposerDraftSnapshot(draftKey).text,
        `${item.key} changed since this thread started. ${workItemReferenceText(item)}`,
      ),
    );
    openThread(environmentId, link.threadId);
  };

  const statusActions =
    item.capabilities.transitions && item.transitions.length > 0
      ? item.transitions.map((transition) => ({
          id: statusActionId({ transitionId: transition.id }),
          title: `${transition.name} → ${transition.toName}`,
          attributes: { disabled: transition.requiresFields },
        }))
      : item.capabilities.statuses.map((status) => ({
          id: statusActionId({ status }),
          title: m(STATUS_LABELS[status]),
          state: status === item.status ? ("on" as const) : ("off" as const),
        }));

  return (
    <ScrollView
      className="flex-1 bg-screen"
      contentContainerStyle={{ padding: 16, gap: 16 }}
      keyboardShouldPersistTaps="handled"
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
    >
      <View className="gap-1">
        <Text className="text-xs text-foreground-muted">
          {item.key}
          {item.updatedAt ? (
            <Text className="text-foreground-tertiary">
              {" · "}
              {gt("Updated {time} ago", { time: relativeTime(item.updatedAt, undefined, m) })}
            </Text>
          ) : null}
        </Text>
        {titleDraft !== null ? (
          <DraftEditor
            label={gt("Title")}
            draft={titleDraft}
            item={item}
            current={titleDraft.conflict?.current?.title ?? item.title}
            onChange={setTitleDraft}
            onSave={() => void saveDraft(titleDraft, setTitleDraft)}
          />
        ) : (
          <Text selectable className="text-xl leading-7 font-t3-bold text-foreground">
            {item.title}
          </Text>
        )}
        {item.invalid ? (
          <Text className="text-sm text-warning">
            {gt("Read-only: {reason}", { reason: item.invalid.message })}
          </Text>
        ) : null}
        {can("title") && titleDraft === null ? (
          <View className="flex-row pt-1">
            <Action
              label={gt("Edit title")}
              onPress={() => setTitleDraft(beginWorkDraft("title", item))}
            />
          </View>
        ) : null}
      </View>

      <View className="flex-row flex-wrap items-center gap-2">
        {writable ? (
          <ListFilterMenu
            label={item.nativeStatus?.name ?? m(STATUS_LABELS[item.status])}
            accessibilityLabel={gt("Change status")}
            actions={statusActions}
            onSelect={(event) => {
              const choice = parseStatusActionId(event);
              if (choice === null) return;
              if ("transitionId" in choice) void changeStatus(choice);
              else confirmStatus(choice.status);
            }}
          />
        ) : (
          <Chip label={item.nativeStatus?.name ?? m(STATUS_LABELS[item.status])} />
        )}
        {item.blocked ? (
          <Chip label={gt("Blocked", { $context: "work item state" })} tone="warning" />
        ) : null}
        {can("priority") ? (
          <PriorityControl item={item} update={update} />
        ) : item.priority ? (
          <Chip label={m(PRIORITY_LABELS[item.priority])} />
        ) : null}
        {can("assignee") ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt("Assignee: {assignee}", {
              assignee: item.assignee?.label ?? gt("Unassigned"),
            })}
            hitSlop={6}
            className="active:opacity-70"
            onPress={() => setAssigning((open) => !open)}
          >
            <Chip label={item.assignee?.label ?? gt("Unassigned")} />
          </Pressable>
        ) : item.assignee ? (
          <Chip label={item.assignee.label} />
        ) : null}
      </View>
      {assigning && can("assignee") ? (
        <AssigneeEditor
          environmentId={environmentId}
          item={item}
          update={update}
          onClose={() => setAssigning(false)}
        />
      ) : null}

      {notice ? (
        <View className="flex-row items-center gap-2 rounded-2xl border border-border bg-card px-3.5 py-2">
          <Text className="flex-1 text-sm font-t3-medium text-foreground">{notice.message}</Text>
          {notice.undo !== null && canWrite ? (
            <Action label={gt("Undo")} onPress={() => void runUndo(notice.undo!)} />
          ) : null}
        </View>
      ) : null}

      <View className="flex-row flex-wrap items-center gap-2">
        {openLink ? (
          <Action
            label={gt("Continue thread")}
            primary
            onPress={() => openThread(environmentId, openLink.threadId)}
          />
        ) : null}
        {canStart ? (
          <ListFilterMenu
            label={openLink ? gt("Start another") : gt("Start thread")}
            accessibilityLabel={gt("Start a thread")}
            active={openLink === undefined}
            actions={MODES.map((mode) => ({ id: mode.value, title: m(mode.label) }))}
            onSelect={(event) => {
              const mode = MODES.find((entry) => entry.value === event);
              if (mode) void startThread(mode.value, openLink !== undefined);
            }}
          />
        ) : null}
        {canStart ? (
          <ListFilterMenu
            label={workspace === "root" ? gt("Project checkout") : gt("New worktree")}
            accessibilityLabel={gt("Choose where the thread works")}
            actions={[
              {
                id: "root",
                title: gt("Project checkout"),
                state: workspace === "root" ? ("on" as const) : ("off" as const),
              },
              {
                id: "worktree",
                title: gt("New worktree"),
                state: workspace === "worktree" ? ("on" as const) : ("off" as const),
                attributes: { disabled: sharedCheckouts },
              },
            ]}
            onSelect={(event) => {
              if (event === "root" || event === "worktree") setWorkspaceChoice(event);
            }}
          />
        ) : null}
        <Action label={gt("Attach to draft")} onPress={() => void attachToDraft()} />
        {canLink ? (
          <Action
            label={linking ? gt("Done linking") : gt("Link a thread")}
            onPress={() => setLinking((open) => !open)}
          />
        ) : null}
        {canComment && item.invalid === null && item.capabilities.comments === "add" ? (
          <Action
            label={gt("Comment", { $context: "verb, opens the comment sheet" })}
            onPress={() =>
              navigation.navigate("WorkComment", {
                environmentId,
                projectId,
                sourceId: item.ref.sourceId,
                itemId: item.ref.itemId,
              })
            }
          />
        ) : null}
        {item.url ? (
          <Action
            label={gt("Open", { $context: "verb, opens the item in its source" })}
            onPress={() => void Linking.openURL(item.url!)}
          />
        ) : null}
      </View>
      {canStart ? (
        <Text className="text-xs text-foreground-muted">
          {workspace === "worktree"
            ? gt("New threads work on branch {branch}.", { branch: workBranchPreview(item) })
            : sharedCheckouts
              ? gt("This project's repositories use their shared checkouts.")
              : gt("New threads work in the project's main checkout.")}
        </Text>
      ) : null}

      {error ? <ErrorBanner message={error} /> : null}

      {linking ? (
        <ThreadLinkPicker
          environmentId={environmentId}
          projectId={projectId}
          linked={item.links.map((link) => link.threadId)}
          onLink={(threadId) => void changeLink(threadId, "link")}
        />
      ) : null}

      {item.links.length > 0 ? (
        <View className="gap-2">
          <SectionTitle>
            <T>Linked threads</T>
          </SectionTitle>
          <View className="overflow-hidden rounded-[24px] border-continuous bg-grouped-card android:rounded-[28px]">
            {item.links.map((link, index) => {
              const shell = shellById.get(link.threadId);
              const prompts = linkPrompts(link, item);
              const changed = changedSinceLink(link, item);
              const actions =
                canLink ||
                changed ||
                (writable && prompts.backToTodo) ||
                (writable && prompts.markDone && item.capabilities.statuses.includes("done"));
              return (
                <View
                  key={link.threadId}
                  className={index === 0 ? undefined : "border-t border-border-subtle"}
                >
                  <ListRow
                    label={shell?.title ?? link.threadId}
                    description={linkedThreadDescription(
                      m(RUN_STATE_LABELS[runStateOf(shell)]),
                      link.run?.status ?? null,
                      changed,
                    )}
                    onPress={() => openThread(environmentId, link.threadId)}
                  />
                  {actions ? (
                    <View className="flex-row flex-wrap gap-2 px-4 pb-3">
                      {changed ? (
                        <Action
                          label={gt("Send update to thread")}
                          onPress={() => void sendUpdate(link)}
                        />
                      ) : null}
                      {writable && prompts.backToTodo ? (
                        <Action
                          label={gt("Back to todo?")}
                          onPress={() =>
                            void changeStatus(
                              { status: "todo" },
                              gt("{key} is back to To do", { key: item.key }),
                            )
                          }
                        />
                      ) : null}
                      {writable &&
                      prompts.markDone &&
                      item.capabilities.statuses.includes("done") ? (
                        <Action
                          label={gt("Mark {key} done?", { key: item.key })}
                          onPress={() =>
                            void changeStatus(
                              { status: "done" },
                              gt("{key} marked done", { key: item.key }),
                            )
                          }
                        />
                      ) : null}
                      {canLink ? (
                        <Action
                          label={gt("Unlink")}
                          onPress={() => void changeLink(link.threadId, "unlink")}
                        />
                      ) : null}
                    </View>
                  ) : null}
                </View>
              );
            })}
          </View>
        </View>
      ) : null}

      {ItemSection ? (
        <ItemSection environmentId={environmentId} projectId={projectId} item={item} />
      ) : null}

      <View className="gap-2">
        <SectionTitle
          trailing={
            can("body") &&
            item.bodyFidelity === "exact" &&
            !item.bodyTruncated &&
            bodyDraft === null ? (
              <Action
                label={gt("Edit")}
                onPress={() => setBodyDraft(beginWorkDraft("body", item))}
              />
            ) : null
          }
        >
          <T>Description</T>
        </SectionTitle>
        {item.bodyFidelity === "lossy" ? (
          <Text className="text-xs text-foreground-muted">
            <T>Some content is only shown in the source.</T>
          </Text>
        ) : null}
        {bodyDraft !== null ? (
          <DraftEditor
            label={gt("Description")}
            multiline
            draft={bodyDraft}
            item={item}
            current={item.body}
            onChange={setBodyDraft}
            onSave={() => void saveDraft(bodyDraft, setBodyDraft)}
          />
        ) : item.body.trim().length === 0 ? (
          <Text className="text-sm text-foreground-muted">
            <T>No description.</T>
          </Text>
        ) : (
          <SelectableMarkdownText
            markdown={item.body}
            textStyle={markdownStyles.nativeTextStyle}
            onLinkPress={(href) => void tryOpenExternalUrl(href, "markdown-link")}
          />
        )}
      </View>

      {item.labels.length > 0 ? (
        <View className="gap-2">
          <SectionTitle>
            <T>Labels</T>
          </SectionTitle>
          <View className="flex-row flex-wrap gap-1.5">
            {item.labels.map((label) => (
              <View key={label} className="rounded-md bg-subtle px-2 py-1">
                <Text className="text-xs font-t3-medium text-foreground-muted">{label}</Text>
              </View>
            ))}
          </View>
        </View>
      ) : null}
      {item.parent ||
      item.blockedBy.length > 0 ||
      item.children.length > 0 ||
      can("parent") ||
      can("blockedBy") ? (
        <View className="gap-2">
          <SectionTitle>
            <T>Relationships</T>
          </SectionTitle>
          {can("parent") ? (
            <RelationshipEditor item={item} field="parent" update={update} />
          ) : item.parent ? (
            <Text className="text-sm text-foreground">
              {gt("Parent: {parent}", { parent: item.parent })}
            </Text>
          ) : null}
          {can("blockedBy") ? (
            <RelationshipEditor item={item} field="blockedBy" update={update} />
          ) : item.blockedBy.length > 0 ? (
            <Text className="text-sm text-foreground">
              {gt("Blocked by: {items}", { items: item.blockedBy.join(", ") })}
            </Text>
          ) : null}
          {item.children.map((child) => (
            <View
              key={child.itemId}
              className="flex-row items-center gap-2"
              accessibilityLabel={`${child.key}, ${child.title}, ${m(STATUS_LABELS[child.status])}`}
            >
              <SymbolView
                name={STATUS_SYMBOLS[child.status].icon}
                size={16}
                tintColorClassName={STATUS_SYMBOLS[child.status].tint}
              />
              <Text className="text-xs text-foreground-muted">{child.key}</Text>
              <Text className="min-w-0 flex-1 text-sm text-foreground" numberOfLines={1}>
                {child.title}
              </Text>
            </View>
          ))}
        </View>
      ) : null}

      <View className="gap-2">
        <SectionTitle>
          <T>Comments</T>
        </SectionTitle>
        {item.comments.length === 0 ? (
          <Text className="text-sm text-foreground-muted">
            <T>No comments yet.</T>
          </Text>
        ) : (
          item.comments.map((comment, index) => (
            <View
              key={comment.id}
              className={index === 0 ? "gap-1" : "gap-1 border-t border-border-subtle pt-3"}
            >
              <Text className="text-xs font-t3-medium text-foreground-muted">
                {comment.author?.label ?? gt("Unknown", { $context: "unknown comment author" })}
                <Text className="font-sans text-foreground-tertiary">
                  {" · "}
                  {gt("{time} ago", { time: relativeTime(comment.createdAt, undefined, m) })}
                </Text>
              </Text>
              <SelectableMarkdownText
                markdown={comment.body}
                textStyle={markdownStyles.nativeTextStyle}
                onLinkPress={(href) => void tryOpenExternalUrl(href, "markdown-link")}
              />
            </View>
          ))
        )}
      </View>
    </ScrollView>
  );
}

/**
 * A title or body edit. A stale save keeps the text and shows the current version once it has
 * reloaded; the owner then reapplies their edit on top of it or discards it.
 */
function DraftEditor({
  label,
  multiline = false,
  draft,
  item,
  current,
  onChange,
  onSave,
}: {
  label: string;
  multiline?: boolean;
  draft: WorkDraft;
  item: Pick<WorkItemSummary, "key" | "revision">;
  current: string;
  onChange: (next: (current: WorkDraft | null) => WorkDraft | null) => void;
  onSave: () => void;
}) {
  const gt = useGT();
  const loaded = workDraftConflictReady(draft, item.revision);
  return (
    <View className="gap-2">
      <AppTextInput
        accessibilityLabel={label}
        className={multiline ? "min-h-32" : undefined}
        multiline={multiline}
        textAlignVertical={multiline ? "top" : "center"}
        value={draft.value}
        onChangeText={(value) =>
          onChange((previous) => (previous === null ? null : editWorkDraft(previous, value)))
        }
      />
      {draft.conflict !== null ? (
        <View className="gap-2 rounded-2xl border border-border bg-card px-3.5 py-3">
          <Text className="text-sm font-t3-medium text-foreground">
            {gt("{key} changed while you were editing.", { key: item.key })}
          </Text>
          <Text selectable className="text-xs text-foreground-muted">
            {loaded
              ? gt("Current version: {current}", {
                  current: current.trim().length === 0 ? gt("(empty)") : current,
                })
              : gt("Loading the current version…")}
          </Text>
          <View className="flex-row flex-wrap gap-2">
            <Action
              label={gt("Reapply my edit")}
              disabled={!loaded}
              onPress={() =>
                onChange((previous) =>
                  previous === null ? null : rebaseWorkDraft(previous, item.revision),
                )
              }
            />
            <Action label={gt("Discard my edit")} onPress={() => onChange(() => null)} />
          </View>
        </View>
      ) : null}
      <View className="flex-row gap-2">
        <Action label={gt("Save")} primary disabled={draft.conflict !== null} onPress={onSave} />
        <Action label={gt("Cancel")} onPress={() => onChange(() => null)} />
      </View>
    </View>
  );
}

/** Threads of the item's project to link, filtered as the owner types. */
function ThreadLinkPicker({
  environmentId,
  projectId,
  linked,
  onLink,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  linked: ReadonlyArray<ThreadId>;
  onLink: (threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const shells = useThreadShells();
  const [query, setQuery] = useState("");
  const candidates = useMemo(
    () => workLinkCandidates(shells, { environmentId, projectId, linked, query, limit: 20 }),
    [environmentId, linked, projectId, query, shells],
  );
  return (
    <View className="gap-1 overflow-hidden rounded-[24px] bg-grouped-card p-3">
      <AppTextInput
        accessibilityLabel={gt("Search threads")}
        placeholder={gt("Search threads")}
        value={query}
        autoFocus
        onChangeText={setQuery}
      />
      {candidates.length === 0 ? (
        <Text className="px-1 py-2 text-sm text-foreground-muted">
          <T>No matching threads.</T>
        </Text>
      ) : (
        candidates.map((shell) => (
          <Pressable
            key={shell.id}
            accessibilityRole="button"
            accessibilityLabel={gt("Link {thread}", { thread: shell.title })}
            className="flex-row items-center gap-2 rounded-xl px-1 py-2.5 active:bg-row-hover"
            onPress={() => onLink(shell.id)}
          >
            <SymbolView name="link" size={15} tintColorClassName="accent-icon-muted" />
            <Text className="min-w-0 flex-1 text-base text-foreground" numberOfLines={1}>
              {shell.title}
            </Text>
          </Pressable>
        ))
      )}
    </View>
  );
}

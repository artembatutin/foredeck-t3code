import { useAtom, useAtomValue } from "@effect/atom-react";
import {
  changedSinceLink,
  linkPrompts,
  mergeComposerText,
  refreshWork,
  RUN_STATE_LABELS,
  runStateOf,
  runWorkUndo,
  WORK_DISMISS_LABEL,
  workDismissUndo,
  workItemReferenceText,
  workItemSignal,
  workRunStatusLabel,
  workSentryFactsText,
  workStartEntry,
  type WorkItemHold,
  type WorkLinkedThreadRow,
  type WorkThreadDeliveryOf,
  workLinkedThreadGroups,
  workSettledThreadsLine,
  workStatusInput,
  workStatusUndo,
  type WorkUndo,
  workUndoMessage,
  workBreakdownProposalOf,
  workBreakdownThread,
  workWaitingLine,
  workWaitingLink,
  workWaitingPanel,
  type WorkWriteOutcome,
  workWriteOutcome,
  workCommentActions,
  workCommentDisplayText,
  workCommentPreview,
  workCommentRuns,
  workCommentsShown,
  type WorkCommentThread,
  workCommentThreads,
  workItemKeyLabel,
  workReplyQuote,
  workReplyQuoted,
} from "@t3tools/client-runtime/fd/work-management";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  WorkComment,
  WorkItemDetail,
  WorkItemId,
  WorkNativeStatus,
  WorkPriority,
  WorkSourceKind,
  WorkThreadLink,
  WorkTransition,
} from "@t3tools/contracts/fd/work-management";
import {
  StackActions,
  type StaticScreenProps,
  useFocusEffect,
  useNavigation,
} from "@react-navigation/native";
import { msg, T, useGT, useMessages, type Msg } from "gt-react-native";
import { type ComponentType, type ReactNode, useCallback, useState } from "react";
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
import { uuidv4 } from "../../lib/uuid";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { useThreadShells } from "../../state/entities";
import { useAtomCommand } from "../../state/use-atom-command";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import {
  createNewTaskDraft,
  getComposerDraftSnapshot,
  setComposerDraftText,
  waitForComposerDraftsLoaded,
} from "../../state/use-composer-drafts";
import { parseStatusActionId, statusActionId } from "./actions";
import { MenuRow, Rows, STATUS_LABELS } from "./shared";
import {
  useWorkItem,
  useWorkShellsKnown,
  useWorkWritable,
  workCommands,
  workEnvironment,
  type WorkItemParams,
  workOlderCommentsAtom,
  workOlderCommentsKey,
} from "./state";
import { useOpenWorkThread } from "./useOpenWorkThread";
import type { WorkEditField } from "./WorkEditSheet";
import { workTimeSummary } from "./WorkTimeSheet";
import { WorkParentRow } from "./WorkParentRow";
import { useWorkStatusWorkflows, WorkStatusMark } from "./WorkStatusMark";
import { useWorkRelatedRows } from "./useWorkRelatedRows";

export type { WorkItemParams };

/**
 * A section another feature adds to the item screen, below its threads. The app's Stack
 * passes it in when registering the screen, so Work never imports the feature. Its `Hold` answers
 * whether the feature holds the item, by calling `children` with that answer, or with null while
 * it has none.
 */
type WorkItemSection = ComponentType<WorkItemSectionProps> & {
  readonly Hold?: ComponentType<{
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
    readonly item: WorkItemDetail;
    readonly children: (hold: WorkItemHold | null) => ReactNode;
  }>;
  /** Answers which delivery each linked thread belongs to, or null while it has none. */
  readonly ThreadDeliveries?: ComponentType<{
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
    readonly item: WorkItemDetail;
    readonly children: (deliveryOf: WorkThreadDeliveryOf | null) => ReactNode;
  }>;
};

interface WorkItemSectionProps {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly item: WorkItemDetail;
  /** Opens the item's start sheet, whether or not this screen offers its Start button. */
  readonly onStart: () => void;
  /** Whether a linked thread of the item is open, which holds back Factory's automatic start. */
  readonly openThread: boolean;
  /**
   * Releases the item's held result, answering with `title` and an Undo, as Dismiss does;
   * undefined without the grant.
   */
  readonly onReleaseResult: ((title: string) => void) | undefined;
}

const SOURCE_NAMES: Record<WorkSourceKind, string | Msg> = {
  markdown: msg({ context: "generic name for where a work item is kept" })`source`,
  github: "GitHub",
  jira: "Jira",
  sentry: "Sentry",
  "code-quality": "SonarQube",
};

const PRIORITIES: ReadonlyArray<{
  readonly value: WorkPriority | "none";
  readonly label: string | Msg;
}> = [
  { value: "high", label: msg({ context: "work item priority" })`High` },
  { value: "medium", label: msg({ context: "work item priority" })`Medium` },
  { value: "low", label: msg({ context: "work item priority" })`Low` },
  { value: "none", label: msg("No priority") },
];

/** One Work item: its fields, its threads, its description and its comments. */
export function WorkItemScreen({
  route,
  itemSection,
}: StaticScreenProps<WorkItemParams> & { readonly itemSection?: WorkItemSection | undefined }) {
  const navigation = useNavigation();
  const gt = useGT();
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
        <AppBar title={gt`Work item`} onBack={() => navigation.goBack()} />
        <ScreenContent surface="screen">
          <View className="flex-1 justify-center">
            {ref === undefined ? (
              <EmptyState
                variant="plain"
                title={gt`Work item not found`}
                detail={gt`This link does not name a Work item.`}
                actionLabel={gt`Open Work`}
                onAction={() => navigation.navigate("WorkList", {})}
              />
            ) : query.error === null ? (
              <AppActivityIndicator
                colorClassName="accent-icon"
                accessibilityLabel={gt`Loading work item`}
              />
            ) : (
              <EmptyState
                variant="plain"
                title={gt`Couldn't load this item`}
                detail={query.error}
                actionLabel={gt`Try again`}
                onAction={refreshQuery}
              />
            )}
          </View>
        </ScreenContent>
      </View>
    );
  }
  const key = `${ref.sourceId}:${ref.itemId}`;
  const loaded = (hold: WorkItemHold | null) => (
    <LoadedItem
      key={key}
      environmentId={environmentId}
      projectId={route.params.projectId}
      item={item}
      hold={hold}
      itemSection={itemSection}
      refreshing={query.isPending}
      onReload={refreshQuery}
      onRefresh={refresh}
    />
  );
  const Hold = itemSection?.Hold;
  return Hold ? (
    <Hold key={key} environmentId={environmentId} projectId={route.params.projectId} item={item}>
      {loaded}
    </Hold>
  ) : (
    loaded(null)
  );
}

interface Undoing {
  readonly restoreRelease: string;
  readonly expectedRevision?: string;
  /** The status the Undo goes back to, which the chooser names. */
  readonly status?: string;
}

interface StatusNotice {
  readonly message: string;
  readonly undo: WorkUndo | null;
}

function LoadedItem({
  environmentId,
  projectId,
  item,
  hold,
  itemSection: ItemSection,
  refreshing,
  onReload,
  onRefresh,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  item: WorkItemDetail;
  /** What the item section's feature says of the item; while it holds it, threads offer nothing. */
  hold: WorkItemHold | null;
  itemSection: WorkItemSection | undefined;
  refreshing: boolean;
  onReload: () => void;
  onRefresh: () => void;
}) {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const gt = useGT();
  const m = useMessages();
  const openThread = useOpenWorkThread();
  const openDetail = useOpenWorkspaceDetail();
  const shells = useThreadShells();
  const shellsKnown = useWorkShellsKnown(environmentId);
  const statusWorkflow =
    useWorkStatusWorkflows(environmentId, [item.ref.sourceId]).get(item.ref.sourceId) ?? null;
  const markdownStyles = useMarkdownPreviewStyles();
  const setStatus = useAtomCommand(workCommands.setStatus);
  const updateItem = useAtomCommand(workCommands.updateItem);
  const setLink = useAtomCommand(workCommands.setLink);
  const dismissResult = useAtomCommand(workCommands.dismissResult);
  const restoreResult = useAtomCommand(workCommands.restoreResult);
  const readDetail = useAtomQueryRunner(workEnvironment.detail, {
    refresh: true,
    reportFailure: false,
  });
  const canWrite = useWorkWritable(environmentId, workCommands.updateItem, "items.write");
  const canComment =
    useWorkWritable(environmentId, workCommands.comment, "comments") &&
    item.invalid === null &&
    item.capabilities.comments === "add";
  const canLink = useWorkWritable(environmentId, workCommands.setLink, "links");
  const canDismiss = useWorkWritable(environmentId, workCommands.dismissResult, "items.write");
  const canStart = useWorkWritable(environmentId, workCommands.startThread, "threads.start");
  const canLogTime =
    useWorkWritable(environmentId, workCommands.logTime, "items.time") && item.invalid === null;
  const canChangeComments = useWorkWritable(environmentId, workCommands.editComment, "comments");
  const commentsPage = useAtomCommand(workCommands.commentsPage);
  const deleteComment = useAtomCommand(workCommands.deleteComment);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<StatusNotice | null>(null);
  const [settledOpen, setSettledOpen] = useState(false);
  const ThreadDeliveries = ItemSection?.ThreadDeliveries;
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
  const openItem = (itemId: WorkItemId) =>
    navigation.dispatch(StackActions.push("WorkItem", { ...params, itemId }));
  const relatedRows = useWorkRelatedRows({
    item,
    workflow: statusWorkflow,
    editable: { parent: can("parent"), blockedBy: can("blockedBy") },
    onEdit: edit,
    onOpenItem: openItem,
  });
  const [older, setOlder] = useAtom(workOlderCommentsAtom(workOlderCommentsKey(params)));
  const [loadingOlder, setLoadingOlder] = useState(false);
  const openStart = () => navigation.navigate("WorkStart", params);

  const shellById = new Map(
    shells
      .filter((shell) => shell.environmentId === environmentId)
      .map((shell) => [shell.id, shell] as const),
  );
  const shellOf = (threadId: ThreadId) => shellById.get(threadId);
  const signal = workItemSignal(item, shellsKnown ? item.links : null, shellOf);
  const waitingLink = workWaitingLink(signal, item.links, shellOf);
  const breakdownThread = workBreakdownThread(signal, waitingLink, item);
  const breakdownProposals = useAtomValue(
    workEnvironment.breakdownProposals({
      environmentId,
      threadIds: breakdownThread === null ? [] : [breakdownThread],
    }),
  );
  const waiting = workWaitingPanel({
    signal,
    link: waitingLink,
    item,
    writable,
    statuses: item.capabilities.statuses,
    breakdownProposal: workBreakdownProposalOf(breakdownProposals, breakdownThread),
  });
  const openLink =
    waitingLink ??
    item.links.find((link) => {
      const state = runStateOf(shellById.get(link.threadId));
      return state === "working" || state === "needs-input" || state === "idle";
    });
  const entry = workStartEntry({
    canStart,
    openThreadId: openLink?.threadId ?? null,
    markDone: waiting?.markDone === true,
    closed: item.status === "done" || item.status === "cancelled",
    hold,
  });
  const { continueThreadId } = entry;
  const held = hold?.held === true;

  /** Shows a write's outcome; a stale write reloads the item so the owner sees why. */
  const report = <A,>(outcome: WorkWriteOutcome<A>): WorkWriteOutcome<A> => {
    if (outcome._tag === "failed") setError(outcome.message);
    else if (outcome._tag === "stale") {
      setError(
        gt`${{ key: item.key }} changed since it was loaded. It has been reloaded; try again.`,
      );
      onReload();
    } else setError(null);
    return outcome;
  };

  const runUndo = async (undo: WorkUndo) => {
    setNotice(null);
    const outcome = await runWorkUndo(undo, {
      setStatus: (input) => setStatus({ environmentId, input }),
      restoreResult: (input) => restoreResult({ environmentId, input }),
      loadTransitions: async () => {
        const read = await readDetail({ environmentId, input: { ref: item.ref } });
        return read._tag === "Success"
          ? { _tag: "Success" as const, value: read.value.transitions }
          : read;
      },
    });
    if (outcome._tag === "candidates") {
      return chooseTransition(outcome.candidates, undefined, {
        restoreRelease: undo.releaseId,
        ...(undo.statusName === undefined ? {} : { status: undo.statusName }),
        ...(undo.status?.expectedRevision === undefined
          ? {}
          : { expectedRevision: undo.status.expectedRevision }),
      });
    }
    const message = workUndoMessage(item.key, outcome, m);
    if (message !== null) setError(message);
  };

  /** An ambiguous Jira status answers with the transitions that reach it. */
  const chooseTransition = (
    candidates: ReadonlyArray<WorkTransition>,
    message: string | undefined,
    undoing: Undoing | undefined,
  ) =>
    Alert.alert(
      gt`Choose a transition`,
      undoing?.status === undefined
        ? undefined
        : gt`Several transitions reach ${{ status: undoing.status }}:`,
      [
        ...candidates
          .filter((candidate) => !candidate.requiresFields)
          .map((candidate) => ({
            text: candidate.name,
            onPress: () => void changeStatus({ transitionId: candidate.id }, message, undoing),
          })),
        { text: gt`Cancel`, style: "cancel" as const },
      ],
    );

  /**
   * Changes status guarded by the revision on screen and offers an Undo guarded by the revision
   * the change produced, so it cannot overwrite a later change by anyone else. `undoing` makes
   * the change an Undo finished on a picked transition, under that Undo's own revision guard.
   */
  const changeStatus = async (
    change: { readonly status: WorkNativeStatus } | { readonly transitionId: string },
    message?: string,
    undoing?: Undoing,
  ) => {
    setNotice(null);
    const before = item;
    const releaseId = uuidv4();
    const input = workStatusInput(
      { ref: before.ref, revision: undoing?.expectedRevision ?? before.revision },
      change,
      { releaseId, ...(undoing === undefined ? {} : { restoreRelease: undoing.restoreRelease }) },
    );
    const outcome = report(workWriteOutcome(await setStatus({ environmentId, input })));
    if (outcome._tag === "candidates") {
      return chooseTransition(outcome.candidates, message, undoing);
    }
    if (outcome._tag !== "success") return;
    setNotice({
      message:
        message ??
        gt`${{ key: item.key }} is now ${{ status: outcome.value.nativeStatus?.name ?? m(STATUS_LABELS[outcome.value.status]) }}`,
      undo: workStatusUndo(before, outcome.value, releaseId),
    });
  };

  const confirmStatus = (status: WorkNativeStatus) => {
    if (status !== "cancelled") return void changeStatus({ status });
    Alert.alert(gt`Cancel ${{ key: item.key }}?`, gt`It stays in the source as cancelled.`, [
      { text: gt`Keep it`, style: "cancel" },
      {
        text: gt`Cancel item`,
        style: "destructive",
        onPress: () => void changeStatus({ status }),
      },
    ]);
  };

  const confirmUnlink = (link: WorkThreadLink, title: string) =>
    Alert.alert(
      gt`Unlink “${{ title }}”?`,
      gt`The item and the thread both stay; only the link between them is removed.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        {
          text: gt`Unlink`,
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

  /** Releases the held result; a section another feature adds does it under its own title. */
  const dismiss = async (title?: string) => {
    setNotice(null);
    const releaseId = uuidv4();
    const outcome = report(
      workWriteOutcome(await dismissResult({ environmentId, input: { ref: item.ref, releaseId } })),
    );
    if (outcome._tag !== "success") return;
    onReload();
    setNotice({
      message: title ?? gt`${{ key: item.key }}: result dismissed`,
      undo: workDismissUndo(item.ref, releaseId),
    });
  };

  const canMarkDone = writable && item.capabilities.statuses.includes("done");
  const markDone = () =>
    void changeStatus({ status: "done" }, gt`${{ key: item.key }} marked done`);
  const backToTodo = () =>
    void changeStatus({ status: "todo" }, gt`${{ key: item.key }} is back to To do`);

  const statusLabel = item.nativeStatus?.name ?? m(STATUS_LABELS[item.status]);
  const statusActions =
    item.capabilities.transitions && item.transitions.length > 0
      ? item.transitions.map((transition) => ({
          id: statusActionId({ transitionId: transition.id }),
          title:
            transition.name === transition.toName
              ? transition.name
              : `${transition.name} → ${transition.toName}`,
          attributes: { disabled: transition.requiresFields },
        }))
      : item.capabilities.statuses
          // Accepting a SonarQube item takes a reason, which the web client asks for.
          .filter((status) => item.kind !== "code-quality" || status !== "cancelled")
          .map((status) => ({
            id: statusActionId({ status }),
            title: m(STATUS_LABELS[status]),
            state: status === item.status ? ("on" as const) : ("off" as const),
          }));
  const priority = PRIORITIES.find((entry) => entry.value === (item.priority ?? "none"));
  const priorityLabel =
    item.nativePriority?.name ?? (priority ? m(priority.label) : gt`No priority`);
  const url = item.url;
  const fixVersionsText =
    (item.fixVersions ?? []).length === 0
      ? gt({ context: "no fix versions" })`None`
      : (item.fixVersions ?? []).join(", ");

  const menuItems: ReadonlyArray<AppBarMenuItem> = [
    ...(held
      ? []
      : [
          {
            id: "attach",
            title: gt`Attach to a new thread draft`,
            onPress: () => void attachToDraft(),
          },
        ]),
    ...(canLink && !held
      ? [
          {
            id: "link",
            title: gt`Link a thread`,
            onPress: () => navigation.navigate("WorkLinkThread", params),
          },
        ]
      : []),
    ...(canComment
      ? [
          {
            id: "comment",
            title: gt`Add comment`,
            onPress: () => navigation.navigate("WorkComment", params),
          },
        ]
      : []),
    ...(can("title") ? [{ id: "title", title: gt`Edit title`, onPress: () => edit("title") }] : []),
    ...(url
      ? [
          {
            id: "open",
            title: gt`Open in ${{ source: m(SOURCE_NAMES[item.kind]) }}`,
            onPress: () => void tryOpenExternalUrl(url, "markdown-link"),
          },
        ]
      : []),
  ];

  const bodyEditable = can("body") && item.bodyFidelity === "exact" && !item.bodyTruncated;

  const commentEdits = item.capabilities.commentEdits === true && item.invalid === null;
  const comments = workCommentsShown(older?.comments ?? [], item.comments);
  const commentsCursor = older === null ? item.commentsCursor : older.cursor;
  const olderLeft = older === null ? item.commentsTruncated : older.cursor !== undefined;
  const authorOf = (comment: WorkComment) =>
    comment.author?.label ?? gt({ context: "unknown comment author" })`Unknown`;

  /** Loads the page before the oldest comment shown, keeping every comment shown with it. */
  const loadOlder = async () => {
    if (commentsCursor === undefined || loadingOlder) return;
    setLoadingOlder(true);
    const outcome = workWriteOutcome(
      await commentsPage({ environmentId, input: { ref: item.ref, cursor: commentsCursor } }),
    );
    setLoadingOlder(false);
    if (outcome._tag !== "success") {
      if (outcome._tag === "failed") setError(outcome.message);
      return;
    }
    setError(null);
    setOlder({ comments: [...outcome.value.comments, ...comments], cursor: outcome.value.cursor });
  };

  const confirmDeleteComment = (comment: WorkComment) =>
    Alert.alert(
      gt`Delete this comment?`,
      gt`It is deleted in ${{ source: m(SOURCE_NAMES[item.kind]) }} too. This cannot be undone.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        {
          text: gt`Delete comment`,
          style: "destructive",
          onPress: async () => {
            const outcome = report(
              workWriteOutcome(
                await deleteComment({
                  environmentId,
                  input: { ref: item.ref, commentId: comment.id },
                }),
              ),
            );
            if (outcome._tag !== "success") return;
            setOlder((current) =>
              current === null
                ? null
                : {
                    ...current,
                    comments: current.comments.filter((each) => each.id !== comment.id),
                  },
            );
          },
        },
      ],
    );

  const commentMenu = (comment: WorkComment) => {
    const actions = workCommentActions(comment, { commentEdits, writable: canChangeComments });
    return [
      ...(canComment
        ? [{ id: "reply", title: gt({ context: "verb, quotes the comment in a new one" })`Reply` }]
        : []),
      ...(actions.edit === "here"
        ? [{ id: "edit", title: gt({ context: "verb, changes the comment" })`Edit` }]
        : []),
      ...(actions.edit === "source" && url
        ? [{ id: "edit-source", title: gt`Edit in ${{ source: m(SOURCE_NAMES[item.kind]) }}` }]
        : []),
      ...(actions.delete
        ? [{ id: "delete", title: gt`Delete comment`, attributes: { destructive: true } }]
        : []),
    ];
  };

  const onCommentAction = (comment: WorkComment, action: string) => {
    if (action === "reply") {
      const author = authorOf(comment);
      navigation.navigate("WorkComment", {
        ...params,
        reply: {
          quote: workReplyQuote(comment, gt`${{ author }} wrote:`),
          author,
          preview: workCommentPreview(comment.body),
        },
      });
    }
    if (action === "edit") {
      navigation.navigate("WorkComment", {
        ...params,
        edit: {
          commentId: comment.id,
          body: comment.body,
          ...(comment.mentions === undefined ? {} : { mentions: comment.mentions }),
        },
      });
    }
    if (action === "edit-source" && url) void tryOpenExternalUrl(url, "markdown-link");
    if (action === "delete") confirmDeleteComment(comment);
  };
  const commentAge = (comment: WorkComment) => formatRelativeTimeLabel(comment.createdAt, m);
  /** `under` heads the thread a reply is set in under; a reply quoting it drops the quote. */
  const renderComment = (comment: WorkComment, under?: WorkComment) => {
    const actions = commentMenu(comment);
    const author = authorOf(comment);
    const replied = under === undefined ? undefined : workReplyQuoted(comment.body, [under]);
    const text =
      replied?.quoted === under && replied !== undefined && replied.rest.length > 0
        ? replied.rest
        : workCommentDisplayText(comment.body);
    return (
      <View key={comment.id} className="gap-1 px-4 py-3">
        <View className="flex-row items-center gap-2">
          <Text className="min-w-0 flex-1 text-xs font-t3-medium text-foreground-muted">
            {author}
            <Text className="font-sans text-foreground-tertiary">
              {" · "}
              {commentAge(comment)}
              {comment.edited === true
                ? ` · ${gt({ context: "a comment changed after it was posted" })`edited`}`
                : null}
            </Text>
          </Text>
          {actions.length > 0 ? (
            <Menu
              title={gt`Actions for ${{ author }}'s comment`}
              actions={actions}
              onPressAction={({ nativeEvent }) => onCommentAction(comment, nativeEvent.event)}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Actions for ${{ author }}'s comment`}
                hitSlop={10}
                className="active:opacity-60"
              >
                <SymbolView name="ellipsis" size={16} tintColorClassName="accent-icon-muted" />
              </Pressable>
            </Menu>
          ) : null}
        </View>
        <SelectableMarkdownText
          markdown={text}
          textStyle={markdownStyles.nativeTextStyle}
          onLinkPress={(href) => void tryOpenExternalUrl(href, "markdown-link")}
        />
      </View>
    );
  };

  /** A conversation: its first comment, and the replies set in under it, oldest first. */
  const renderThread = ({ root, replies }: WorkCommentThread<WorkComment>) =>
    replies.length === 0 ? (
      renderComment(root)
    ) : (
      <View key={root.id}>
        {renderComment(root)}
        <View
          accessibilityLabel={gt`Replies to ${{ author: authorOf(root) }}`}
          className="ml-4 border-l-2 border-border"
        >
          {replies.map((reply) => renderComment(reply, root))}
        </View>
      </View>
    );
  const threads = new Map(workCommentThreads(comments).map((thread) => [thread.root.id, thread]));

  const renderLinkRow = ({ link, name }: WorkLinkedThreadRow<(typeof item.links)[number]>) => {
    const shell = shellById.get(link.threadId);
    const title = shell?.title ?? gt({ context: "fallback title of a thread" })`Thread`;
    const prompts = linkPrompts(link, item);
    const changed = changedSinceLink(link, item);
    const offerDone = canMarkDone && prompts.markDone;
    const actions = [
      ...(changed ? [{ id: "update", title: gt`Send update to thread` }] : []),
      ...(writable && prompts.backToTodo
        ? [{ id: "todo", title: gt`Move ${{ key: item.key }} back to To do` }]
        : []),
      ...(offerDone ? [{ id: "done", title: gt`Mark ${{ key: item.key }} done` }] : []),
      ...(canLink && !(held && hold?.launched(link.threadId) === true)
        ? [{ id: "unlink", title: gt`Unlink`, attributes: { destructive: true } }]
        : []),
    ];
    return (
      <View key={link.threadId} className="flex-row items-center bg-grouped-card">
        <RowPressable
          accessibilityRole="button"
          accessibilityLabel={gt`Open thread ${{ title }}`}
          className="min-w-0 flex-1"
          onPress={() => openThread(environmentId, link.threadId)}
        >
          <ListRowLayout
            // A delivery's thread is named for its role, not a title that repeats the item's.
            label={name ?? title}
            description={[
              m(RUN_STATE_LABELS[runStateOf(shell)]),
              link.run ? gt`last run ${{ status: workRunStatusLabel(link.run.status, m) }}` : null,
              changed ? gt`item changed since it started` : null,
              offerDone ? gt`ready to mark done` : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          />
        </RowPressable>
        {actions.length > 0 ? (
          <Menu
            title={gt`Actions for ${{ title }}`}
            actions={actions}
            onPressAction={({ nativeEvent }) => {
              if (nativeEvent.event === "update") void sendUpdate(link.threadId);
              if (nativeEvent.event === "todo") backToTodo();
              if (nativeEvent.event === "done") markDone();
              if (nativeEvent.event === "unlink") confirmUnlink(link, title);
            }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Actions for ${{ title }}`}
              className="size-11 items-center justify-center active:opacity-60"
            >
              <SymbolView name="ellipsis" size={18} tintColorClassName="accent-icon-muted" />
            </Pressable>
          </Menu>
        ) : null}
      </View>
    );
  };

  const linkedThreads = (deliveryOf: WorkThreadDeliveryOf | null) => {
    const groups = workLinkedThreadGroups(item.links, deliveryOf);
    const settled = groups.settled;
    const settledLine = settled === null ? "" : workSettledThreadsLine(settled, m);
    return (
      <ListSection title={gt`Threads`}>
        <Rows>
          {settled === null ? null : (
            <RowPressable
              accessibilityRole="button"
              accessibilityLabel={settledLine}
              accessibilityState={{ expanded: settledOpen }}
              className="bg-grouped-card"
              onPress={() => setSettledOpen((open) => !open)}
            >
              <ListRowLayout
                label={settledLine}
                accessory={
                  <SymbolView
                    name={settledOpen ? "chevron.up" : "chevron.down"}
                    size={16}
                    tintColorClassName="accent-chevron"
                  />
                }
              />
            </RowPressable>
          )}
          {settled !== null && settledOpen ? settled.rows.map(renderLinkRow) : null}
          {groups.shown.map(renderLinkRow)}
          {groups.earlier.map(renderLinkRow)}
        </Rows>
      </ListSection>
    );
  };
  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={workItemKeyLabel(item)}
        onBack={() => navigation.goBack()}
        menus={[{ title: gt`Item actions`, icon: "ellipsis.circle", items: menuItems }]}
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
                  label={gt({ context: "work item state" })`Blocked`}
                  size="compact"
                  pillClassName="bg-warning"
                  textClassName="text-warning-foreground"
                />
              ) : null}
              {item.updatedAt ? (
                <Text className="text-xs text-foreground-tertiary">
                  {gt`Updated ${{ time: formatRelativeTimeLabel(item.updatedAt, m) }}`}
                </Text>
              ) : null}
            </View>
            {item.sentry ? (
              <Text selectable className="text-xs text-foreground-muted">
                {workSentryFactsText(item, { firstSeen: true }, m)}
              </Text>
            ) : null}
          </View>

          {item.invalid ? (
            <Notice
              icon="exclamationmark.triangle"
              message={gt`This item is read-only: ${{ reason: item.invalid.message }}`}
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
                  label={gt`Undo`}
                  onPress={() => void runUndo(notice.undo!)}
                />
              ) : null}
            </View>
          ) : null}
          {error ? <ErrorBanner message={error} /> : null}

          {waiting !== null ? (
            <View className="gap-2 rounded-2xl border border-border bg-card px-3.5 py-3">
              <View className="flex-row items-start gap-3">
                <View className="pt-0.5">
                  <SymbolView
                    name="exclamationmark.circle"
                    size={16}
                    tintColorClassName="accent-adaptive-amber-700-300"
                  />
                </View>
                <Text className="min-w-0 flex-1 text-sm font-t3-medium text-foreground">
                  {workWaitingLine(waiting, m)}
                </Text>
              </View>
              {item.held?.statusMoveSkipped !== undefined ? (
                <Text className="text-xs text-foreground-muted">
                  {gt`Not moved in Jira: ${{ reason: item.held.statusMoveSkipped }}`}
                </Text>
              ) : null}
              {item.held?.markDoneFailed !== undefined ? (
                <Text className="text-xs text-foreground">
                  {gt`Merged, but could not be marked done: ${{ reason: item.held.markDoneFailed }}`}
                </Text>
              ) : null}
              {(waiting.proposed || waiting.unproposed) &&
              waiting.threadId !== null &&
              waiting.threadId !== continueThreadId ? (
                <Button
                  size="compact"
                  label={gt`Open thread`}
                  onPress={() => openThread(environmentId, waiting.threadId!)}
                />
              ) : null}
              {waiting.markDone ? (
                <Button
                  size="compact"
                  tone={entry.primary === "mark-done" ? "primary" : "secondary"}
                  label={gt`Mark ${{ key: item.key }} done`}
                  onPress={markDone}
                />
              ) : null}
              {waiting.backToTodo ? (
                <Button
                  size="compact"
                  label={gt`Move ${{ key: item.key }} back to To do`}
                  onPress={backToTodo}
                />
              ) : null}
              {waiting.dismiss && canDismiss ? (
                <Button
                  size="compact"
                  tone="text"
                  label={m(WORK_DISMISS_LABEL)}
                  onPress={() => void dismiss()}
                />
              ) : null}
            </View>
          ) : null}

          {continueThreadId !== null ? (
            <Button
              fullWidth
              tone={entry.primary === "continue" ? "primary" : "secondary"}
              icon="text.bubble"
              label={gt`Continue thread`}
              onPress={() => openThread(environmentId, continueThreadId)}
            />
          ) : null}
          {entry.start ? (
            <Button
              fullWidth
              tone={entry.primary === "start" ? "primary" : "secondary"}
              icon="play"
              label={gt({ context: "button that opens the sheet to start work on an item" })`Start`}
              onPress={openStart}
            />
          ) : null}

          <ListSection title={gt`Details`}>
            <Rows>
              {writable && statusActions.length > 0 ? (
                <MenuRow
                  label={gt({ context: "work item field" })`Status`}
                  detail={statusLabel}
                  accessibilityLabel={gt`Change status`}
                  actions={statusActions}
                  onSelect={(event) => {
                    const choice = parseStatusActionId(event);
                    if (choice === null) return;
                    if ("transitionId" in choice) void changeStatus(choice);
                    else confirmStatus(choice.status);
                  }}
                />
              ) : (
                <ListRowLayout
                  label={gt({ context: "work item field" })`Status`}
                  detail={statusLabel}
                />
              )}
              {can("priority") ? (
                <MenuRow
                  label={gt({ context: "work item field" })`Priority`}
                  detail={priorityLabel}
                  accessibilityLabel={gt`Change priority`}
                  actions={PRIORITIES.map((entry) => ({
                    id: entry.value,
                    title: m(entry.label),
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
                <ListRowLayout
                  label={gt({ context: "work item field" })`Priority`}
                  detail={priorityLabel}
                />
              ) : null}
              {can("assignee") ? (
                <ListRow
                  label={gt`Assignee`}
                  detail={item.assignee?.label ?? gt`Unassigned`}
                  onPress={() => edit("assignee")}
                />
              ) : item.assignee ? (
                <ListRowLayout label={gt`Assignee`} detail={item.assignee.label} />
              ) : null}
              {can("labels") ? (
                <ListRow
                  label={gt`Labels`}
                  description={
                    item.labels.length === 0
                      ? gt({ context: "no labels" })`None`
                      : item.labels.join(", ")
                  }
                  onPress={() => edit("labels")}
                />
              ) : item.labels.length > 0 ? (
                <ListRowLayout label={gt`Labels`} description={item.labels.join(", ")} />
              ) : null}
              {item.capabilities.fields.includes("fixVersions") ? (
                can("fixVersions") ? (
                  <ListRow
                    label={gt`Fix versions`}
                    description={fixVersionsText}
                    onPress={() => edit("fixVersions")}
                  />
                ) : (
                  <ListRowLayout label={gt`Fix versions`} description={fixVersionsText} />
                )
              ) : null}
              {item.time === undefined ? null : canLogTime ? (
                <ListRow
                  label={gt({ context: "work item field, logged time" })`Time`}
                  description={workTimeSummary(item.time, gt)}
                  onPress={() => edit("time")}
                />
              ) : (
                <ListRowLayout
                  label={gt({ context: "work item field, logged time" })`Time`}
                  description={workTimeSummary(item.time, gt)}
                />
              )}
              <WorkParentRow
                item={item}
                workflow={statusWorkflow}
                editable={can("parent")}
                onEdit={() => edit("parent")}
                onOpenItem={openItem}
              />
              {relatedRows}
            </Rows>
          </ListSection>

          {item.links.length > 0 ? (
            ThreadDeliveries ? (
              <ThreadDeliveries environmentId={environmentId} projectId={projectId} item={item}>
                {linkedThreads}
              </ThreadDeliveries>
            ) : (
              linkedThreads(null)
            )
          ) : null}

          {ItemSection ? (
            <ItemSection
              environmentId={environmentId}
              projectId={projectId}
              item={item}
              onStart={openStart}
              openThread={openLink !== undefined}
              onReleaseResult={canDismiss && writable ? (title) => void dismiss(title) : undefined}
            />
          ) : null}

          <ListSection
            title={gt`Description`}
            trailing={
              bodyEditable ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={gt`Edit description`}
                  hitSlop={14}
                  className="px-2 active:opacity-60"
                  onPress={() => edit("body")}
                >
                  <Text className="text-sm font-t3-medium text-link">{gt`Edit`}</Text>
                </Pressable>
              ) : undefined
            }
            {...(item.bodyFidelity === "lossy"
              ? {
                  footer: gt`Some content is only shown in ${{ source: m(SOURCE_NAMES[item.kind]) }}.`,
                }
              : {})}
          >
            <View className="px-4 py-3">
              {item.body.trim().length === 0 ? (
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
          </ListSection>

          {item.children.length > 0 ? (
            <ListSection title={gt`Sub-items`}>
              <Rows>
                {item.children.map((child) => (
                  <ListRow
                    key={child.itemId}
                    leading={
                      <WorkStatusMark status={child.status} workflow={statusWorkflow} size={20} />
                    }
                    label={child.title}
                    description={`${child.key} · ${m(STATUS_LABELS[child.status])}`}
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
            title={gt`Comments`}
            {...(olderLeft && commentsCursor === undefined
              ? { footer: gt`Older comments are not shown.` }
              : {})}
          >
            <Rows>
              {olderLeft && commentsCursor !== undefined ? (
                <ListActionRow
                  icon="arrow.up"
                  label={gt`Show older comments`}
                  loading={loadingOlder}
                  onPress={() => void loadOlder()}
                />
              ) : null}
              {comments.length === 0 ? (
                <View className="px-4 py-3">
                  <Text className="text-sm text-foreground-muted">
                    <T>No comments yet.</T>
                  </Text>
                </View>
              ) : null}
              {workCommentRuns([...threads.values()].map(({ root }) => root)).map((run) => {
                const [first] = run;
                const last = run.at(-1);
                if (!first || !last) return null;
                const runThreads = run.flatMap(({ id }) => threads.get(id) ?? []);
                if (run.length === 1) return runThreads.map(renderThread);
                return (
                  <WorkCommentFold
                    key={first.id}
                    summary={`${workCommentDisplayText(last.body)} · ${commentAge(last)}`}
                  >
                    {runThreads.map(renderThread)}
                  </WorkCommentFold>
                );
              })}
              {canComment ? (
                <ListActionRow
                  icon="plus"
                  label={gt`Add comment`}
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

/** One delivery's consecutive Factory comments as one line, its latest, that opens to them all. */
function WorkCommentFold({
  summary,
  children,
}: {
  readonly summary: string;
  readonly children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={summary}
        accessibilityState={{ expanded: open }}
        className="min-h-11 flex-row items-center gap-2 px-4 py-3 active:opacity-70"
        onPress={() => setOpen(!open)}
      >
        <SymbolView
          name={open ? "chevron.down" : "chevron.right"}
          size={14}
          tintColorClassName="accent-chevron"
        />
        <Text className="min-w-0 flex-1 text-sm text-foreground-muted" numberOfLines={1}>
          {summary}
        </Text>
      </Pressable>
      {open ? children : null}
    </View>
  );
}

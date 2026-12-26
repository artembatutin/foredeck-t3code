import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  AgentReviewCheck,
  AgentReviewConcern,
  AgentReviewProposal,
  AgentReviewWriteResult,
} from "@t3tools/contracts/fd/agent-review";
import { type StaticScreenProps, useNavigation } from "@react-navigation/native";
import { select as gtSelect, T, useGT } from "gt-react-native";
import { type ReactNode, useState } from "react";
import { Alert, Pressable, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { FitSheet } from "../../components/ui/FitSheet";
import { ListSection } from "../../components/ui/ListSection";
import { Notice } from "../../components/ui/Notice";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { useOpenWorkspaceDetail } from "../../features/layout/useOpenWorkspaceDetail";
import { changeRequestTermKind } from "../../lib/changeRequestTerm";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { composerPullRequests } from "../../state/pull-requests";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  concernLocation,
  fixLandsOnAnotherAuthor,
  newerProposal,
  reviewCommandError,
  reviewHeadMoved,
  shortSha,
  tickedConcernIds,
} from "./logic";
import { NotVerifiedSection, ReviewBadge, ReviewRow, SeverityBadge } from "../review-findings";
import { useVerdictLabel } from "./parts";
import { agentReviewCommands, agentReviewEnvironment, useAgentReviewWritable } from "./state";
import { useStartReview } from "./useReviewWithAgent";

export type AgentReviewParams = {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
};

/**
 * The review an agent proposed in a thread: its concerns to tick, discard or restore and post to
 * the pull request, a Close that ends the review, its check results and what it did not verify.
 * Editing a concern's text is done on web and desktop.
 */
export function AgentReviewSheet({ route }: StaticScreenProps<AgentReviewParams>) {
  const { environmentId, threadId } = route.params;
  const gt = useGT();
  const query = useEnvironmentQuery(
    agentReviewEnvironment.proposal({ environmentId, input: { threadId } }),
  );
  // A write's answer can be newer than the query's until the query reads again.
  const [written, setWritten] = useState<AgentReviewProposal | null>(null);
  const proposal = newerProposal(query.data?.proposal ?? null, written);
  if (proposal === null) {
    return (
      <ReviewSheetFrame title={gt`Agent review`}>
        {query.error !== null ? (
          <View className="gap-2">
            <ErrorBanner message={gt`Couldn't load the review: ${{ error: query.error }}`} />
            <Button
              label={gt`Try again`}
              tone="secondary"
              loading={query.isPending}
              onPress={query.refresh}
            />
          </View>
        ) : query.data === null ? (
          <View className="items-center py-8">
            <AppActivityIndicator colorClassName="accent-icon" />
          </View>
        ) : (
          <Text className="px-1 text-sm text-foreground-muted">
            <T>The agent has not proposed a review in this thread yet.</T>
          </Text>
        )}
      </ReviewSheetFrame>
    );
  }
  return (
    <ReviewSheet
      key={proposal.id}
      environmentId={environmentId}
      proposal={proposal}
      onWritten={setWritten}
    />
  );
}

function ReviewSheetFrame(props: {
  readonly title: string;
  readonly subtitle?: string;
  readonly busy?: boolean;
  readonly footer?: ReactNode;
  readonly children: ReactNode;
}) {
  const navigation = useNavigation();
  return (
    <FitSheet
      header={
        <SheetHeader
          title={props.title}
          {...(props.subtitle === undefined ? {} : { subtitle: props.subtitle })}
          onCancel={() => navigation.goBack()}
          dismissDisabled={props.busy}
        />
      }
      footer={props.footer}
      contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 16, paddingBottom: 20 }}
    >
      <View className="gap-4" pointerEvents={props.busy ? "none" : "auto"}>
        {props.children}
      </View>
    </FitSheet>
  );
}

type Pending = "discard" | "post" | "fix" | "close";

function ReviewSheet({
  environmentId,
  proposal,
  onWritten,
}: {
  readonly environmentId: EnvironmentId;
  readonly proposal: AgentReviewProposal;
  readonly onWritten: (proposal: AgentReviewProposal) => void;
}) {
  const gt = useGT();
  const verdictLabel = useVerdictLabel();
  const openDetail = useOpenWorkspaceDetail();
  const { projectId, repository, number, headSha } = proposal.pullRequest;
  const detail = useEnvironmentQuery(
    composerPullRequests.detail({ environmentId, input: { projectId, repository, number } }),
  ).data;
  const term = changeRequestTermKind(sourceControlClients.get(detail?.provider).changeRequest);
  const moved = reviewHeadMoved(proposal, detail?.headSha);

  const setDiscarded = useAtomCommand(agentReviewCommands.setDiscarded, { reportFailure: false });
  const post = useAtomCommand(agentReviewCommands.post, { reportFailure: false });
  const fix = useAtomCommand(agentReviewCommands.fix, { reportFailure: false });
  const close = useAtomCommand(agentReviewCommands.close, { reportFailure: false });
  const canDiscard = useAgentReviewWritable(environmentId, agentReviewCommands.setDiscarded);
  const canPost = useAgentReviewWritable(environmentId, agentReviewCommands.post);
  const canFix = useAgentReviewWritable(environmentId, agentReviewCommands.fix);
  const canClose = useAgentReviewWritable(environmentId, agentReviewCommands.close);
  const canReviewAgain = useAgentReviewWritable(environmentId, agentReviewCommands.start);
  const navigation = useNavigation();
  const reviewAgain = useStartReview({ onOpen: () => navigation.goBack() });

  const [unticked, setUnticked] = useState<ReadonlySet<string>>(() => new Set());
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ticked = tickedConcernIds(proposal, unticked);
  const open = proposal.state === "open";
  const busy = pending !== null;
  const writeBase = { proposalId: proposal.id, expectedRevision: proposal.revision };

  const run = async (
    kind: Pending,
    call: () => Promise<AtomCommandResult<AgentReviewWriteResult, unknown>>,
  ) => {
    setPending(kind);
    setError(null);
    const result = await call();
    setPending(null);
    if (result._tag === "Success") {
      onWritten(result.value.proposal);
      if (result.value.stale)
        setError(
          gt`The review changed before your change reached it. Check the new review and try again.`,
        );
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    setError(reviewCommandError(result) ?? gt`The review request failed.`);
  };
  const discard = (concern: AgentReviewConcern, discarded: boolean) =>
    void run("discard", () =>
      setDiscarded({
        environmentId,
        input: { ...writeBase, concernIds: [concern.id], discarded },
      }),
    );
  const tick = (concern: AgentReviewConcern, value: boolean) =>
    setUnticked((current) => {
      const next = new Set(current);
      if (value) next.delete(concern.id);
      else next.add(concern.id);
      return next;
    });
  const postTicked = () => {
    if (ticked.length === 0) return;
    const concernIds = ticked;
    void run("post", () => post({ environmentId, input: { ...writeBase, concernIds } }));
  };
  const askPost = () =>
    Alert.alert(
      gt`Post the ticked concerns to the ${gtSelect({ term }, { mr: "MR", cr: "change request", other: "PR" })}?`,
      gt`They are posted as one review with its verdict and summary. Posted comments can only be removed on the host.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        { text: gt`Post`, onPress: postTicked },
      ],
    );
  const fixTicked = () => {
    if (ticked.length === 0) return;
    const concernIds = ticked;
    void run("fix", () => fix({ environmentId, input: { ...writeBase, concernIds } }));
  };
  const askFix = () => {
    if (!fixLandsOnAnotherAuthor(detail ?? null)) return fixTicked();
    Alert.alert(
      gt`Fix on someone else's branch?`,
      gt`${{ author: detail?.author?.login ?? "" }} opened this ${gtSelect({ term }, { mr: "MR", cr: "change request", other: "PR" })}. Pushing the fix would land on their branch.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        { text: gt`Fix anyway`, onPress: fixTicked },
      ],
    );
  };
  const closeReview = async () => {
    setPending("close");
    setError(null);
    const result = await close({ environmentId, input: { proposalId: proposal.id } });
    setPending(null);
    if (result._tag === "Success") {
      onWritten(result.value);
      navigation.goBack();
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    setError(reviewCommandError(result) ?? gt`The review request failed.`);
  };
  const askClose = () => {
    if (ticked.length === 0) return void closeReview();
    Alert.alert(
      gt`Close the review?`,
      gt`Some ticked concerns were neither posted nor fixed. Closing leaves them behind; you can review the pull request again.`,
      [
        { text: gt`Keep the review`, style: "cancel" },
        { text: gt`Close`, onPress: () => void closeReview() },
      ],
    );
  };
  const openThread = (threadId: ThreadId) => {
    navigation.goBack();
    openDetail({ name: "Thread", params: { environmentId, threadId } });
  };

  const postable = canPost && open;
  const fixable = canFix && open;
  const closable = canClose && open;
  return (
    <ReviewSheetFrame
      title={gt`Agent review · ${{ count: proposal.concerns.length }}`}
      subtitle={gt`at ${{ head: shortSha(headSha) }}`}
      busy={busy}
      footer={
        postable || fixable || closable ? (
          <View className="gap-2">
            {postable ? (
              <Button
                fullWidth
                tone="contrast"
                label={
                  pending === "post"
                    ? gt`Posting…`
                    : gt`Post ${{ count: ticked.length }} to ${gtSelect({ term }, { mr: "MR", cr: "change request", other: "PR" })}`
                }
                loading={pending === "post"}
                disabled={busy || ticked.length === 0}
                onPress={askPost}
              />
            ) : null}
            {fixable ? (
              <Button
                fullWidth
                tone="text"
                label={
                  pending === "fix"
                    ? gt`Starting…`
                    : gt`Fix ${{ count: ticked.length }} in a thread`
                }
                disabled={busy || ticked.length === 0}
                onPress={askFix}
              />
            ) : null}
            {closable ? (
              <Button
                fullWidth
                tone="text"
                label={gt`Close`}
                loading={pending === "close"}
                disabled={busy}
                onPress={askClose}
              />
            ) : null}
          </View>
        ) : undefined
      }
    >
      {moved ? (
        <View className="gap-3">
          <Notice
            icon="exclamationmark.triangle"
            message={gt`New commits were pushed since this review.`}
          />
          {canReviewAgain ? (
            <Button
              size="compact"
              icon="arrow.clockwise"
              label={reviewAgain.starting ? gt`Starting review…` : gt`Review again`}
              disabled={reviewAgain.starting}
              onPress={() =>
                void reviewAgain.start({ environmentId, projectId, repository, number })
              }
            />
          ) : null}
        </View>
      ) : null}
      {error !== null ? <ErrorBanner message={error} /> : null}
      <View className="flex-row px-1">
        <ReviewBadge
          tone={
            proposal.verdict === "request-changes"
              ? "blocking"
              : proposal.verdict === "approve"
                ? "success"
                : "neutral"
          }
          label={verdictLabel(proposal.verdict)}
        />
      </View>
      <Text className="px-1 text-sm text-foreground">{proposal.summary}</Text>
      <ListSection title={gt`Concerns`}>
        {proposal.concerns.length === 0 ? (
          <Text className="px-4 py-3 text-sm text-foreground-muted">
            <T>No concerns.</T>
          </Text>
        ) : (
          proposal.concerns.map((concern, index) => (
            <View
              key={concern.id}
              className={index === 0 ? undefined : "border-t border-border-subtle"}
            >
              <ConcernRow
                concern={concern}
                ticked={ticked.includes(concern.id)}
                selectable={(postable || fixable) && !busy}
                discardable={canDiscard && open && !busy}
                onTick={(value) => tick(concern, value)}
                onDiscard={(value) => discard(concern, value)}
                onOpenThread={openThread}
              />
            </View>
          ))
        )}
      </ListSection>
      {proposal.checks.length > 0 ? (
        <ListSection title={gt`Checks`}>
          {proposal.checks.map((check, index) => (
            <View
              key={check.name}
              className={index === 0 ? undefined : "border-t border-border-subtle"}
            >
              <CheckRow check={check} />
            </View>
          ))}
        </ListSection>
      ) : null}
      <NotVerifiedSection items={proposal.notVerified} />
    </ReviewSheetFrame>
  );
}

function ConcernRow({
  concern,
  ticked,
  selectable,
  discardable,
  onTick,
  onDiscard,
  onOpenThread,
}: {
  readonly concern: AgentReviewConcern;
  readonly ticked: boolean;
  readonly selectable: boolean;
  readonly discardable: boolean;
  readonly onTick: (ticked: boolean) => void;
  readonly onDiscard: (discarded: boolean) => void;
  readonly onOpenThread: (threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const location = concernLocation(concern);
  const proposed = concern.state.type === "proposed";
  const discarded = concern.state.type === "discarded";
  return (
    <View className="bg-grouped-card px-4 py-3">
      <ReviewRow
        dimmed={discarded}
        struck={discarded}
        leading={
          selectable && proposed ? (
            <Pressable
              accessibilityRole="checkbox"
              accessibilityLabel={gt`Include ${{ location }}`}
              accessibilityState={{ checked: ticked }}
              hitSlop={8}
              onPress={() => onTick(!ticked)}
            >
              <SymbolView
                name={ticked ? "checkmark.circle.fill" : "circle"}
                size={22}
                tintColorClassName={ticked ? "accent-primary-text" : "accent-icon-muted"}
              />
            </Pressable>
          ) : null
        }
        badge={<SeverityBadge severity={concern.severity} />}
        location={location}
        text={concern.body}
        expanded={expanded}
        onPress={() => setExpanded(!expanded)}
        trailing={
          <>
            <ConcernState concern={concern} onOpenThread={onOpenThread} />
            {discardable && (proposed || discarded) ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={
                  discarded ? gt`Restore ${{ location }}` : gt`Discard ${{ location }}`
                }
                hitSlop={8}
                className="active:opacity-70"
                onPress={() => onDiscard(!discarded)}
              >
                <SymbolView
                  name={discarded ? "arrow.uturn.backward" : "xmark"}
                  size={15}
                  tintColorClassName="accent-icon-muted"
                />
              </Pressable>
            ) : null}
          </>
        }
      />
    </View>
  );
}

/** Where a concern went: a posted one opens its host comment, a fixing one its thread. */
function ConcernState({
  concern,
  onOpenThread,
}: {
  readonly concern: AgentReviewConcern;
  readonly onOpenThread: (threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const state = concern.state;
  switch (state.type) {
    case "proposed":
      return null;
    case "discarded":
      return (
        <Text className="text-xs text-foreground-muted">
          <T>Discarded</T>
        </Text>
      );
    case "posted":
      return (
        <Pressable
          accessibilityRole="link"
          accessibilityLabel={gt`Open the posted comment on ${{ location: concernLocation(concern) }}`}
          hitSlop={8}
          className="active:opacity-70"
          onPress={() => void tryOpenExternalUrl(state.url, "pull-request")}
        >
          <Text className="text-xs font-t3-medium text-primary-text">
            <T>Posted</T>
          </Text>
        </Pressable>
      );
    case "fixing":
      return (
        <Pressable
          accessibilityRole="button"
          hitSlop={8}
          className="active:opacity-70"
          onPress={() => onOpenThread(state.threadId)}
        >
          <Text className="text-xs font-t3-medium text-primary-text">
            <T>Fixing</T>
          </Text>
        </Pressable>
      );
    case "fixed":
      return (
        <Text className="font-mono text-xs text-foreground-muted">
          {gt`Fixed in ${{ commit: shortSha(state.commit) }}`}
        </Text>
      );
  }
}

function CheckRow({ check }: { readonly check: AgentReviewCheck }) {
  const gt = useGT();
  const label =
    check.result === "passed"
      ? gt`${{ name: check.name }} passed`
      : check.result === "failed"
        ? gt`${{ name: check.name }} failed`
        : gt`${{ name: check.name }} not run`;
  return (
    <View className="flex-row items-start gap-3 px-4 py-3">
      <SymbolView
        name={
          check.result === "passed"
            ? "checkmark.circle"
            : check.result === "failed"
              ? "xmark.circle.fill"
              : "circle.dashed"
        }
        size={16}
        tintColorClassName={
          check.result === "passed"
            ? "accent-adaptive-emerald-600-400"
            : check.result === "failed"
              ? "accent-danger-foreground"
              : "accent-icon-muted"
        }
      />
      <View className="min-w-0 flex-1 gap-0.5">
        <Text className="text-sm text-foreground">{label}</Text>
        {check.note.trim().length > 0 ? (
          <Text className="text-xs text-foreground-muted">{check.note}</Text>
        ) : null}
      </View>
    </View>
  );
}

import {
  editWorkProposalEntry,
  followWorkProposal,
  keepWorkProposalEdits,
  selectWorkProposalEntry,
  settleWorkProposalWrite,
  takeWorkProposal,
  toggleWorkProposalChangePick,
  workProposalAfterLabel,
  workProposalAllCreated,
  workProposalChangeMessage,
  workProposalCloseNeedsConfirm,
  workProposalCreatedLabel,
  workProposalCreateLabel,
  workProposalDraft,
  type WorkProposalDraft,
  workProposalDraftState,
  workProposalHeading,
  workProposalNotTriedLabel,
  type WorkProposalRow,
  workProposalRowLine,
  workProposalRows,
  workProposalSave,
  workProposalShown,
  workProposalToCreate,
  workWriteOutcome,
} from "@t3tools/client-runtime/fd/work-management";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/shell";
import { type EnvironmentId, MessageId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  WorkItemRef,
  WorkProposal,
  WorkProposalEntryId,
  WorkProposalId,
  WorkProposalWriteResult,
} from "@t3tools/contracts/fd/work-management";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { type StaticScreenProps, useNavigation } from "@react-navigation/native";
import { T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Alert, Pressable, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { ListSection } from "../../components/ui/ListSection";
import { Notice } from "../../components/ui/Notice";
import { useMarkdownPreviewStyles } from "../../features/files/FileMarkdownPreview";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { uuidv4 } from "../../lib/uuid";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { useProject, useServerConfigs, useThreadShell } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { Field, Rows, WorkSheet } from "./shared";
import { useWorkWritable, workCommands, workEnvironment } from "./state";

export type WorkProposalParams = {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
};

/**
 * A thread's proposed items, to pick, edit and create from. Reordering and dependencies are edited
 * on web and desktop; this sheet shows them.
 */
export function WorkProposalSheet({ route }: StaticScreenProps<WorkProposalParams>) {
  const { environmentId, threadId } = route.params;
  const gt = useGT();
  const query = useEnvironmentQuery(
    workEnvironment.proposal({ environmentId, input: { threadId } }),
  );
  // The proposal a create from this sheet was sent for: once it made every item the server closes
  // it, and the sheet keeps showing the keys, as the web card does.
  const [finished, setFinished] = useState<WorkProposalId | null>(null);
  const shown = workProposalShown(query.data?.proposal ?? null, finished);
  if (shown === null) {
    return (
      <WorkSheet title={gt`Proposed items`}>
        {query.error !== null ? (
          <ErrorBanner message={gt`Couldn't load the proposed items: ${{ error: query.error }}`} />
        ) : query.data === null ? (
          <View className="items-center py-8">
            <AppActivityIndicator colorClassName="accent-icon" />
          </View>
        ) : (
          <Text className="px-1 text-sm text-foreground-muted">
            <T>This thread has no open proposed items.</T>
          </Text>
        )}
      </WorkSheet>
    );
  }
  return (
    <ProposalSheet
      key={shown.id}
      environmentId={environmentId}
      proposal={shown}
      onCreating={setFinished}
    />
  );
}

type Pending = "save" | "create" | "close";

function ProposalSheet({
  environmentId,
  proposal,
  onCreating,
}: {
  readonly environmentId: EnvironmentId;
  readonly proposal: WorkProposal;
  readonly onCreating: (id: WorkProposalId) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const saveProposal = useAtomCommand(workCommands.saveProposal);
  const createItems = useAtomCommand(workCommands.createProposalItems);
  const closeProposal = useAtomCommand(workCommands.closeProposal);
  const canSave = useWorkWritable(environmentId, workCommands.saveProposal, "proposals");
  const canCreate = useWorkWritable(environmentId, workCommands.createProposalItems, "proposals");
  const canClose = useWorkWritable(environmentId, workCommands.closeProposal, "proposals");

  // The proposal last seen and the draft following it, as the web card keeps them.
  const [held, setHeld] = useState(() => ({
    followed: proposal,
    draft: workProposalDraft(proposal),
  }));
  const [openEntry, setOpenEntry] = useState<WorkProposalEntryId | null>(null);
  const [askingForChanges, setAskingForChanges] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (proposal !== held.followed) {
    setHeld({
      followed: proposal,
      draft: followWorkProposal(held.draft, proposal) ?? workProposalDraft(proposal),
    });
  }

  const draft = held.draft;
  const state = workProposalDraftState(draft);
  const rows = workProposalRows(draft);
  const allCreated = workProposalAllCreated(draft.base);
  const toCreate = workProposalToCreate(draft);
  const editable = canSave && pending === null && proposal.state === "open";
  const edit = (change: (current: WorkProposalDraft) => WorkProposalDraft) =>
    setHeld((current) => ({ ...current, draft: change(current.draft) }));
  const settle = (result: WorkProposalWriteResult, from?: WorkProposalDraft) =>
    setHeld((current) => ({
      ...current,
      draft: settleWorkProposalWrite(from ?? current.draft, result) ?? current.draft,
    }));

  /** Writes `next`: the saved proposal, else whether it changed underneath or failed. */
  const save = async (
    next: WorkProposalDraft,
    as: Pending,
  ): Promise<WorkProposal | "stale" | "failed"> => {
    const planned = workProposalSave(next, m);
    if (planned._tag === "Invalid") {
      setError(planned.message);
      return "failed";
    }
    setPending(as);
    setError(null);
    const outcome = workWriteOutcome(await saveProposal({ environmentId, input: planned.input }));
    setPending(null);
    if (outcome._tag !== "success") {
      if (outcome._tag !== "candidates") setError(outcome.message);
      return "failed";
    }
    settle(outcome.value, next);
    return outcome.value.stale ? "stale" : outcome.value.proposal;
  };

  // The ticks are part of the draft, so a create first saves them, then creates from that revision.
  const create = async () => {
    if (state === "changed" || toCreate === 0) return;
    const base = state === "edited" ? await save(draft, "create") : draft.base;
    if (typeof base === "string") return;
    onCreating(base.id);
    setPending("create");
    setError(null);
    const outcome = workWriteOutcome(
      await createItems({
        environmentId,
        input: { proposalId: base.id, expectedRevision: base.revision },
      }),
    );
    setPending(null);
    if (outcome._tag === "success") settle(outcome.value);
    else if (outcome._tag !== "candidates") setError(outcome.message);
  };
  const close = async () => {
    if (proposal.state === "closed") return navigation.goBack();
    setPending("close");
    setError(null);
    const outcome = workWriteOutcome(
      await closeProposal({ environmentId, input: { proposalId: proposal.id } }),
    );
    setPending(null);
    if (outcome._tag === "success") navigation.goBack();
    else if (outcome._tag !== "candidates") setError(outcome.message);
  };
  const askClose = () => {
    if (!workProposalCloseNeedsConfirm(proposal)) return void close();
    Alert.alert(
      gt`Close the proposed items?`,
      gt`Some selected items have not been created. Closing leaves them uncreated; the agent can propose again.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        { text: gt`Close list`, style: "destructive", onPress: () => void close() },
      ],
    );
  };
  const openItem = (ref: WorkItemRef) => {
    navigation.goBack();
    navigation.navigate("WorkItem", {
      environmentId,
      projectId: proposal.projectId,
      sourceId: ref.sourceId,
      itemId: ref.itemId,
    });
  };

  const canAsk = canSave && !allCreated && proposal.state === "open";
  if (askingForChanges && canAsk) {
    return (
      <ChangeRequestView
        environmentId={environmentId}
        proposal={proposal}
        draft={draft}
        onBack={() => setAskingForChanges(false)}
        onSent={() => navigation.goBack()}
      />
    );
  }

  const opened = rows.find((row) => row.entry.id === openEntry);
  if (opened !== undefined) {
    return (
      <EntryView
        row={opened}
        editable={editable && opened.state._tag !== "created"}
        pending={pending !== null}
        error={error}
        onBack={() => {
          setError(null);
          setOpenEntry(null);
        }}
        onOpenItem={openItem}
        onSave={async (title, body) => {
          const saved = await save(
            editWorkProposalEntry(draft, opened.entry.id, { title, body }),
            "save",
          );
          // The list offers to keep the edit or take the new one.
          if (saved === "stale") setOpenEntry(null);
          return typeof saved !== "string";
        }}
      />
    );
  }

  const changed = state === "changed" && canSave;
  return (
    <WorkSheet
      title={workProposalHeading(rows.length, m)}
      subtitle={proposal.parent}
      busy={pending !== null}
      footer={
        canCreate || canClose ? (
          <View className="gap-2">
            {canCreate && !allCreated ? (
              <Button
                fullWidth
                tone="contrast"
                label={pending === "create" ? gt`Creating…` : workProposalCreateLabel(toCreate, m)}
                loading={pending === "create"}
                disabled={pending !== null || changed || toCreate === 0}
                onPress={() => void create()}
              />
            ) : null}
            {canClose ? (
              <Button
                fullWidth
                tone="text"
                label={gt`Close`}
                disabled={pending !== null}
                onPress={askClose}
              />
            ) : null}
          </View>
        ) : undefined
      }
    >
      {proposal.note !== undefined ? (
        <Text className="px-1 text-sm text-foreground-muted">{proposal.note}</Text>
      ) : null}
      {changed ? (
        <View className="gap-3">
          <Notice
            icon="exclamationmark.triangle"
            message={gt`The proposed items changed while you were editing them. Keep your edits over the new list, or take the new list as it is.`}
          />
          <View className="flex-row gap-3">
            <Button
              size="compact"
              label={gt`Keep my edits`}
              disabled={pending !== null}
              onPress={() => edit(keepWorkProposalEdits)}
            />
            <Button
              size="compact"
              tone="text"
              label={gt`Take the new list`}
              disabled={pending !== null}
              onPress={() => edit(takeWorkProposal)}
            />
          </View>
        </View>
      ) : null}
      {error !== null ? <ErrorBanner message={error} /> : null}
      {allCreated ? (
        <Text className="px-1 text-sm text-foreground-muted">
          {workProposalCreatedLabel(rows.length, m)}
        </Text>
      ) : null}
      <ListSection>
        <Rows>
          {rows.map((row) => (
            <EntryRow
              key={row.entry.id}
              row={row}
              selectable={canSave}
              editable={editable}
              onSelect={(selected) =>
                edit((current) => selectWorkProposalEntry(current, row.entry.id, selected))
              }
              onOpen={() => setOpenEntry(row.entry.id)}
              onOpenItem={openItem}
            />
          ))}
        </Rows>
      </ListSection>
      {canAsk ? (
        <Button
          size="compact"
          icon="text.bubble"
          label={gt`Ask for changes`}
          disabled={pending !== null}
          onPress={() => setAskingForChanges(true)}
        />
      ) : null}
    </WorkSheet>
  );
}

/**
 * Ask for changes: the project's saved prompts stacked in the order they are turned on, plus one
 * note, sent to the proposal's thread as one message with the thread's current model.
 */
function ChangeRequestView({
  environmentId,
  proposal,
  draft,
  onBack,
  onSent,
}: {
  readonly environmentId: EnvironmentId;
  readonly proposal: WorkProposal;
  readonly draft: WorkProposalDraft;
  readonly onBack: () => void;
  readonly onSent: () => void;
}) {
  const gt = useGT();
  const thread = useThreadShell({ environmentId, threadId: proposal.threadId });
  const project = useProject({ environmentId, projectId: proposal.projectId });
  const settings = useServerConfigs().get(environmentId)?.settings;
  const prompts =
    settings === undefined || project === null
      ? []
      : (resolveProjectSettings(settings, project.id, project).settings.savedPrompts ?? []);
  const startTurn = useAtomCommand(threadEnvironment.startTurn, { reportFailure: false });
  const [picked, setPicked] = useState<ReadonlyArray<string>>([]);
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pickedTexts = picked.flatMap((id) => {
    const entry = prompts.find((each) => each.id === id);
    return entry === undefined ? [] : [entry.prompt];
  });
  const message = workProposalChangeMessage(draft, pickedTexts, note);
  const working = thread !== null && threadRuntimeIsActive(thread.runtime);
  const noteLabel = gt`Anything else to change`;

  const send = async () => {
    if (message === null || thread === null || working) return;
    setSending(true);
    setError(null);
    const result = await startTurn({
      environmentId,
      input: {
        creationSource: "mobile",
        threadId: thread.id,
        message: {
          messageId: MessageId.make(uuidv4()),
          role: "user",
          text: message,
          attachments: [],
        },
        ...(thread.modelSelection ? { modelSelection: thread.modelSelection } : {}),
        runtimeMode: thread.runtimeMode,
        interactionMode: thread.interactionMode,
      },
    });
    setSending(false);
    if (result._tag === "Success") return onSent();
    if (!isAtomCommandInterrupted(result)) setError(gt`Could not send the change request.`);
  };

  return (
    <WorkSheet
      title={gt`Ask for changes`}
      subtitle={proposal.parent}
      busy={sending}
      footer={
        <View className="gap-2">
          {working ? (
            <Text className="px-1 text-xs text-foreground-muted">
              <T>The agent is working. Send once it finishes.</T>
            </Text>
          ) : null}
          <Button
            fullWidth
            tone="contrast"
            label={sending ? gt`Sending…` : gt`Send`}
            loading={sending}
            disabled={message === null || thread === null || working || sending}
            onPress={() => void send()}
          />
        </View>
      }
    >
      <Button
        size="compact"
        tone="text"
        icon="chevron.left"
        label={gt`All proposed items`}
        disabled={sending}
        onPress={onBack}
      />
      {prompts.length > 0 ? (
        <Field label={gt`Saved prompts`}>
          <ListSection>
            <Rows>
              {prompts.map((entry) => {
                const on = picked.includes(entry.id);
                return (
                  <Pressable
                    key={entry.id}
                    accessibilityRole="checkbox"
                    accessibilityLabel={entry.name}
                    accessibilityState={{ checked: on, disabled: sending }}
                    disabled={sending}
                    className="flex-row items-center gap-3 bg-grouped-card px-4 py-3 active:opacity-70"
                    onPress={() =>
                      setPicked((current) => toggleWorkProposalChangePick(current, entry.id))
                    }
                  >
                    <SymbolView
                      name={on ? "checkmark.circle.fill" : "circle"}
                      size={22}
                      tintColorClassName={on ? "accent-primary-text" : "accent-icon-muted"}
                    />
                    <Text className="min-w-0 flex-1 text-base text-foreground" numberOfLines={1}>
                      {entry.name}
                    </Text>
                  </Pressable>
                );
              })}
            </Rows>
          </ListSection>
        </Field>
      ) : null}
      <Field label={noteLabel}>
        <AppTextInput
          accessibilityLabel={noteLabel}
          className="min-h-32"
          multiline
          textAlignVertical="top"
          editable={!sending}
          value={note}
          onChangeText={setNote}
        />
      </Field>
      {error !== null ? <ErrorBanner message={error} /> : null}
    </WorkSheet>
  );
}

function EntryRow({
  row,
  selectable,
  editable,
  onSelect,
  onOpen,
  onOpenItem,
}: {
  readonly row: WorkProposalRow;
  readonly selectable: boolean;
  readonly editable: boolean;
  readonly onSelect: (selected: boolean) => void;
  readonly onOpen: () => void;
  readonly onOpenItem: (ref: WorkItemRef) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { entry, position, state } = row;
  const line = workProposalRowLine(row, m);
  const details = [line.type, line.estimate, line.after].filter((part) => part !== null);
  const created = state._tag === "created" ? state : null;
  return (
    <View className="gap-1 bg-grouped-card px-4 py-3">
      <View className="min-w-0 flex-row items-center gap-3">
        {selectable && created === null ? (
          <Pressable
            accessibilityRole="checkbox"
            accessibilityLabel={gt`Create item ${{ position }}`}
            accessibilityState={{ checked: entry.selected, disabled: !editable }}
            disabled={!editable}
            hitSlop={8}
            onPress={() => onSelect(!entry.selected)}
          >
            <SymbolView
              name={entry.selected ? "checkmark.circle.fill" : "circle"}
              size={22}
              tintColorClassName={entry.selected ? "accent-primary-text" : "accent-icon-muted"}
            />
          </Pressable>
        ) : null}
        <Text className="text-sm text-foreground-muted">{position}.</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Open item ${{ position }}: ${{ title: entry.title }}`}
          className="min-w-0 flex-1 active:opacity-70"
          onPress={onOpen}
        >
          <Text className="text-base text-foreground" numberOfLines={2}>
            {entry.title}
          </Text>
        </Pressable>
        {created !== null ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Open ${{ key: created.key }}`}
            hitSlop={8}
            className="active:opacity-70"
            onPress={() => onOpenItem(created.ref)}
          >
            <Text className="text-sm font-t3-medium text-primary-text">{created.key}</Text>
          </Pressable>
        ) : null}
      </View>
      {details.length > 0 ? (
        <Text className="text-xs text-foreground-muted">{details.join(" · ")}</Text>
      ) : null}
      <EntryOutcome row={row} />
    </View>
  );
}

function EntryOutcome({ row }: { readonly row: WorkProposalRow }) {
  const m = useMessages();
  if (row.state._tag === "failed") {
    return <Text className="text-xs text-danger-foreground">{row.state.message}</Text>;
  }
  if (row.state._tag === "notTried") {
    return (
      <Text className="text-xs text-foreground-muted">
        {workProposalNotTriedLabel(row.state.dependency, m)}
      </Text>
    );
  }
  return null;
}

/** One entry's body, with the edit sheet's title and description fields where it may be edited. */
function EntryView({
  row,
  editable,
  pending,
  error,
  onBack,
  onOpenItem,
  onSave,
}: {
  readonly row: WorkProposalRow;
  readonly editable: boolean;
  readonly pending: boolean;
  readonly error: string | null;
  readonly onBack: () => void;
  readonly onOpenItem: (ref: WorkItemRef) => void;
  readonly onSave: (title: string, body: string) => Promise<boolean>;
}) {
  const gt = useGT();
  const m = useMessages();
  const markdownStyles = useMarkdownPreviewStyles();
  const { entry, position, state } = row;
  const [editing, setEditing] = useState<{ title: string; body: string } | null>(null);
  const after = workProposalAfterLabel(row.after, m);
  const titleLabel = gt({ context: "a proposed item's title" })`Title`;
  const bodyLabel = gt({ context: "a proposed item's body" })`Description`;
  const save = async () => {
    if (editing === null) return;
    if (await onSave(editing.title, editing.body)) setEditing(null);
  };
  return (
    <WorkSheet
      title={gt`Item ${{ position }}`}
      subtitle={state._tag === "created" ? state.key : entry.type}
      busy={pending}
      footer={
        editing !== null ? (
          <Button
            fullWidth
            tone="contrast"
            label={pending ? gt`Saving…` : gt`Save`}
            loading={pending}
            disabled={editing.title.trim() === ""}
            onPress={() => void save()}
          />
        ) : undefined
      }
    >
      <Button
        size="compact"
        tone="text"
        icon="chevron.left"
        label={gt`All proposed items`}
        onPress={onBack}
      />
      {editing !== null ? (
        <>
          <Field label={titleLabel}>
            <AppTextInput
              accessibilityLabel={titleLabel}
              autoFocus
              value={editing.title}
              onChangeText={(title) => setEditing({ ...editing, title })}
            />
          </Field>
          <Field label={bodyLabel} hint={gt`Markdown is supported.`}>
            <AppTextInput
              accessibilityLabel={bodyLabel}
              className="min-h-48"
              multiline
              textAlignVertical="top"
              value={editing.body}
              onChangeText={(body) => setEditing({ ...editing, body })}
            />
          </Field>
        </>
      ) : (
        <>
          <Text className="px-1 text-lg font-t3-medium text-foreground">{entry.title}</Text>
          {after !== null ? (
            <Text className="px-1 text-sm text-foreground-muted">{after}</Text>
          ) : null}
          {state._tag === "created" ? (
            <Button
              size="compact"
              label={gt`Open ${{ key: state.key }}`}
              onPress={() => onOpenItem(state.ref)}
            />
          ) : null}
          <EntryOutcome row={row} />
          <ListSection>
            <View className="px-4 py-3">
              {entry.body.trim().length === 0 ? (
                <Text className="text-sm text-foreground-muted">
                  <T>No description.</T>
                </Text>
              ) : (
                <SelectableMarkdownText
                  markdown={entry.body}
                  textStyle={markdownStyles.nativeTextStyle}
                  onLinkPress={(href) => void tryOpenExternalUrl(href, "markdown-link")}
                />
              )}
            </View>
          </ListSection>
          {editable ? (
            <Button
              size="compact"
              icon="square.and.pencil"
              label={gt`Edit`}
              onPress={() => setEditing({ title: entry.title, body: entry.body })}
            />
          ) : null}
        </>
      )}
      {error !== null ? <ErrorBanner message={error} /> : null}
    </WorkSheet>
  );
}

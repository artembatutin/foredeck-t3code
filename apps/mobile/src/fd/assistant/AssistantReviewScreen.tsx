import { useAtomValue } from "@effect/atom-react";
import {
  REVIEW_PROVIDER_NOTE,
  reviewDestinationFacts,
  reviewEditable,
  reviewEdited,
  type ReviewEditing,
  reviewEditingAfter,
  reviewEditingOf,
  reviewEditOvertaken,
  type ReviewFact,
  reviewFailureText,
  reviewFreezeNote,
  reviewKindNote,
  reviewLimitFacts,
  reviewOverrideFact,
  reviewRoleFact,
  reviewSaveInput,
  reviewScopeFieldLabel,
  reviewStartAvailability,
} from "@t3tools/client-runtime/fd/assistant";
import {
  ASSISTANT_TITLE_MAX,
  type AssistantReviewKind,
  type AssistantReviewSnapshot,
  type EnvironmentId,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import type { WorkSourceId } from "@t3tools/contracts/fd/work-management";
import {
  StackActions,
  type StaticScreenProps,
  useNavigation,
  usePreventRemove,
} from "@react-navigation/native";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { View } from "react-native";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListSection } from "../../components/ui/ListSection";
import { Notice } from "../../components/ui/Notice";
import { uuidv4 } from "../../lib/uuid";
import { useAtomCommand } from "../../state/use-atom-command";
import { AssistantPage, FactRow, TextRows } from "./parts";
import { assistantCommands, useAssistantThread } from "./state";

export type AssistantReviewParams = {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly ideaId: string;
};

type ListField = "acceptanceCriteria" | "constraints" | "decisions";

const LIST_FIELDS: ReadonlyArray<{
  readonly name: ListField;
  readonly title: string;
  readonly entry: string;
}> = [
  { name: "acceptanceCriteria", title: "Acceptance criteria", entry: "Acceptance criterion" },
  { name: "constraints", title: "Restrictions", entry: "Restriction" },
  { name: "decisions", title: "Decisions", entry: "Decision" },
];

/**
 * What an idea would capture and run, for its owner to edit and start. Everything is read when it
 * opens and after each save; only the server's own comparison decides what a start does.
 */
export function AssistantReviewScreen({ route }: StaticScreenProps<AssistantReviewParams>) {
  const navigation = useNavigation();
  const manager = useAssistantThread(route.params.environmentId, route.params.projectId);
  if (manager === null) {
    return (
      <AssistantPage title="Review and start">
        <EmptyState
          variant="plain"
          title="Open the conversation first"
          detail="A review belongs to the assistant's conversation on this environment. Open it from the Assistant page, then review this idea."
          actionLabel="Back"
          onAction={() => navigation.goBack()}
        />
      </AssistantPage>
    );
  }
  return <Review {...route.params} managerThreadId={manager.id} />;
}

function Facts({ facts }: { facts: ReadonlyArray<ReviewFact> }) {
  return facts.map((fact) => <FactRow key={fact.key} label={fact.label} value={fact.value} />);
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <View className="gap-1.5">
      <Text textRole="footnote" className="px-1 font-t3-medium text-foreground-muted">
        {label}
      </Text>
      {children}
    </View>
  );
}

function Review({
  environmentId,
  projectId,
  ideaId,
  managerThreadId,
}: AssistantReviewParams & { managerThreadId: ThreadId }) {
  const navigation = useNavigation();
  const read = useAtomCommand(assistantCommands.readReview, { reportFailure: false });
  const revise = useAtomCommand(assistantCommands.reviseReview, { reportFailure: false });
  const start = useAtomCommand(assistantCommands.startReview, { reportFailure: false });
  const permitted = useAtomValue(assistantCommands.startReview.permissionAtom(environmentId));
  const mayEdit = useAtomValue(assistantCommands.reviseReview.permissionAtom(environmentId));
  const [kind, setKind] = useState<AssistantReviewKind>("single");
  const [sourceId, setSourceId] = useState<WorkSourceId | undefined>(undefined);
  const [snapshot, setSnapshot] = useState<AssistantReviewSnapshot | null>(null);
  const [editing, setEditing] = useState<ReviewEditing | null>(null);
  const [pending, setPending] = useState<"save" | "start" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reviewRead = useRef(0);
  const selectionKey = JSON.stringify([kind, sourceId]);
  const [reviewedSelectionKey, setReviewedSelectionKey] = useState<string | null>(null);
  const reviewing = reviewedSelectionKey !== selectionKey;
  // One per version: repeating a confirmation after a lost reply converges on what it started.
  const request = useRef<{ readonly version: string; readonly id: string } | null>(null);
  const leaving = useRef(false);

  const refresh = async (saved = false) => {
    const sequence = ++reviewRead.current;
    const result = await read({
      environmentId,
      input: {
        projectId,
        ideaId,
        managerThreadId,
        kind,
        ...(sourceId === undefined ? {} : { sourceId }),
      },
    });
    // A newer selection or leaving invalidates every older response, errors included.
    if (sequence !== reviewRead.current) return;
    if (result._tag === "Failure") {
      setError(reviewFailureText(result.cause));
      return;
    }
    setReviewedSelectionKey(selectionKey);
    setSnapshot(result.value);
    setEditing((current) =>
      saved || current === null
        ? reviewEditingOf(result.value)
        : reviewEditingAfter(current, result.value),
    );
  };
  const refreshRef = useRef(refresh);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the committed read to the selection effect below
  useLayoutEffect(() => {
    refreshRef.current = refresh;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the review from the server when it opens and when how to deliver it changes
  useEffect(() => {
    void refreshRef.current();
    return () => {
      reviewRead.current += 1;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the selection is the trigger; the read takes it from the committed render
  }, [selectionKey]);

  const edited = editing !== null && reviewEdited(editing);
  usePreventRemove(edited || pending !== null, ({ data }) => {
    if (leaving.current) return navigation.dispatch(data.action);
    if (pending !== null) {
      Dialog.alert("Still working", "Wait for this to finish before leaving.");
      return;
    }
    Dialog.alert("Discard your edits?", "A start uses what is saved. Unsaved edits are lost.", [
      { text: "Keep editing", style: "cancel" },
      {
        text: "Discard edits",
        style: "destructive",
        onPress: () => {
          leaving.current = true;
          navigation.dispatch(data.action);
        },
      },
    ]);
  });

  if (snapshot === null || editing === null) {
    return (
      <AssistantPage title="Review and start">
        <EmptyState
          variant="plain"
          title={error === null ? "Reading the review" : "The review could not be read"}
          detail={error ?? "Reading what a start would capture and run."}
          {...(error === null
            ? {}
            : {
                actionLabel: "Try again",
                onAction: () => {
                  setError(null);
                  void refresh();
                },
              })}
        />
      </AssistantPage>
    );
  }

  const canEdit = reviewEditable({ permitted: mayEdit, briefTruncated: snapshot.briefTruncated });
  const { draft } = editing;
  const availability = reviewStartAvailability(snapshot, { permitted, edited });
  const { target: where } = snapshot;
  const editable = pending === null && canEdit;
  const overtaken = reviewEditOvertaken(editing, snapshot);
  const shownKind = where.kindFixed ? where.kind : kind;

  const save = async () => {
    setPending("save");
    setError(null);
    const result = await revise({ environmentId, input: reviewSaveInput(editing) });
    if (result._tag === "Failure") setError(reviewFailureText(result.cause));
    await refresh(result._tag === "Success");
    setPending(null);
  };

  const confirm = async () => {
    if (pending !== null || reviewing || !availability.canStart) return;
    setPending("start");
    setError(null);
    const requestId =
      request.current?.version === snapshot.reviewVersion ? request.current.id : uuidv4();
    request.current = { version: snapshot.reviewVersion, id: requestId };
    const result = await start({
      environmentId,
      input: {
        projectId: snapshot.projectId,
        ideaId: snapshot.ideaId,
        managerThreadId,
        // As the snapshot being confirmed says, whatever was last asked for.
        kind: where.kind,
        ...(where.source === null ? {} : { sourceId: where.source.sourceId }),
        reviewVersion: snapshot.reviewVersion,
        requestId,
      },
    });
    if (result._tag === "Success") {
      leaving.current = true;
      setPending(null);
      // Back to the Assistant page, whose focus read shows the new assignment.
      navigation.dispatch(StackActions.popTo("Assistant", { environmentId }));
      return;
    }
    setError(reviewFailureText(result.cause));
    await refresh();
    setPending(null);
  };

  const setList = (name: ListField, entries: ReadonlyArray<string>) =>
    setEditing({ ...editing, draft: { ...draft, [name]: entries } });

  return (
    <AssistantPage
      title={availability.label}
      guardBack={edited || pending !== null}
      footer={
        edited ? (
          <>
            <Button
              fullWidth
              tone="primary"
              label={pending === "save" ? "Saving edits…" : "Save edits"}
              loading={pending === "save"}
              disabled={pending !== null || reviewing || !canEdit || overtaken}
              onPress={() => void save()}
            />
            <Button
              fullWidth
              tone="text"
              label="Discard edits"
              disabled={pending !== null}
              onPress={() => setEditing(reviewEditingOf(snapshot))}
            />
          </>
        ) : (
          <Button
            fullWidth
            tone="primary"
            label={pending === "start" ? "Starting…" : availability.action}
            loading={pending === "start"}
            disabled={pending !== null || reviewing || !availability.canStart}
            onPress={() => void confirm()}
          />
        )
      }
    >
      <Text textRole="footnote" className="text-foreground-muted">
        {reviewFreezeNote(snapshot.start.mode)}
      </Text>

      {availability.blockers.length > 0 ? (
        <ListSection
          title={snapshot.start.mode === "amend" ? "It cannot resume yet" : "It cannot start yet"}
        >
          <TextRows lines={availability.blockers} />
        </ListSection>
      ) : null}

      {overtaken ? (
        <ErrorBanner message="This idea changed after you began editing, so your edits cannot be saved over it. Discard them to see what it says now." />
      ) : null}
      {error !== null ? <ErrorBanner message={error} /> : null}
      {edited && !overtaken ? (
        <Notice message="Unsaved edits. A start uses what is saved." />
      ) : null}

      <View className="gap-4">
        <Text textRole="headline" className="font-t3-semibold text-foreground">
          What is delivered
        </Text>
        <Field label="Title">
          <AppTextInput
            accessibilityLabel="Short title"
            placeholder={snapshot.title.text}
            maxLength={ASSISTANT_TITLE_MAX}
            editable={editable}
            value={draft.title}
            onChangeText={(title) => setEditing({ ...editing, draft: { ...draft, title } })}
          />
        </Field>
        <Field label="Goal">
          <AppTextInput
            accessibilityLabel="Goal"
            className="min-h-24"
            multiline
            textAlignVertical="top"
            editable={editable}
            value={draft.goal}
            onChangeText={(goal) => setEditing({ ...editing, draft: { ...draft, goal } })}
          />
        </Field>
        {LIST_FIELDS.map(({ name, title, entry }) => (
          <Field key={name} label={title}>
            {draft[name].length === 0 ? (
              <Text textRole="footnote" className="px-1 text-foreground-muted">
                None yet.
              </Text>
            ) : null}
            {draft[name].map((value, index) => (
              <AppTextInput
                // The list only grows at its end, and an emptied box stays until it is saved away.
                // oxlint-disable-next-line react/no-array-index-key
                key={index}
                accessibilityLabel={`${entry} ${index + 1}`}
                multiline
                textAlignVertical="top"
                editable={editable}
                value={value}
                onChangeText={(text) =>
                  setList(
                    name,
                    draft[name].map((other, at) => (at === index ? text : other)),
                  )
                }
              />
            ))}
            {canEdit ? (
              <Button
                size="compact"
                tone="secondary"
                icon="plus"
                label={`Add ${entry.toLowerCase()}`}
                disabled={!editable}
                onPress={() => setList(name, [...draft[name], ""])}
              />
            ) : null}
          </Field>
        ))}
        {snapshot.briefTruncated ? (
          <Text textRole="footnote" className="text-foreground-muted">
            This text is too long to show whole, so it is edited with the assistant.
          </Text>
        ) : !mayEdit ? (
          <Text textRole="footnote" className="text-foreground-muted">
            This device is not allowed to edit ideas on this environment.
          </Text>
        ) : null}
      </View>

      {snapshot.openQuestions.length > 0 ? (
        <ListSection title="Open questions">
          <TextRows lines={snapshot.openQuestions} />
        </ListSection>
      ) : null}
      {snapshot.conversationNotes.items.length > 0 ? (
        <ListSection title="Conversation notes, not delivered">
          <TextRows muted lines={snapshot.conversationNotes.items} />
        </ListSection>
      ) : null}
      {snapshot.scopeChanges !== null && snapshot.scopeChanges.length > 0 ? (
        <ListSection title="Changed since the last capture">
          {snapshot.scopeChanges.map(({ field, previous, next }) => (
            <FactRow
              key={field}
              label={reviewScopeFieldLabel(field)}
              value={[
                ...previous.map((line) => `Was: ${line}`),
                ...next.map((line) => `Now: ${line}`),
              ].join("\n")}
            />
          ))}
        </ListSection>
      ) : null}

      <ListSection
        title="Deliver as"
        footer={`${reviewKindNote(shownKind, snapshot.pipeline)}${
          where.kindFixed ? " An attempt under way keeps how it was started." : ""
        }`}
      >
        {(
          [
            { value: "single", label: "Single item" },
            { value: "parent", label: "Plan into tasks" },
          ] as const
        ).map((option) => (
          <ListChoiceRow
            key={option.value}
            label={option.label}
            selected={option.value === shownKind}
            disabled={pending !== null || where.kindFixed}
            onPress={() => setKind(option.value)}
          />
        ))}
      </ListSection>

      {where.sources.length > 1 ? (
        <ListSection title="Work source">
          {where.sources.map((source) => (
            <ListChoiceRow
              key={source.sourceId}
              label={source.label}
              description={source.identity}
              selected={source.sourceId === (sourceId ?? where.source?.sourceId)}
              disabled={pending !== null}
              onPress={() => setSourceId(source.sourceId)}
            />
          ))}
        </ListSection>
      ) : null}

      <ListSection
        title="Where it goes"
        footer={reviewing ? "Updating the review for your selection…" : undefined}
      >
        <Facts facts={reviewDestinationFacts(where)} />
      </ListSection>

      <ListSection title="What it runs with" footer={REVIEW_PROVIDER_NOTE}>
        <Facts
          facts={[
            reviewRoleFact("Author", snapshot.roles.author),
            reviewRoleFact("Reviewer", snapshot.roles.reviewer),
            ...(where.kind === "parent" ? [reviewRoleFact("Planner", snapshot.roles.planner)] : []),
            {
              key: "runtime",
              label: "Runtime mode",
              value: snapshot.runtime.ceiling ?? "Could not be resolved",
            },
            reviewOverrideFact(snapshot.overrides),
          ]}
        />
      </ListSection>

      <ListSection title="Allowances and checks">
        <Facts facts={reviewLimitFacts(snapshot)} />
      </ListSection>

      {snapshot.start.mode !== "none" && !availability.canStart && !edited ? (
        <ListSection>
          <ListActionRow
            icon="arrow.clockwise"
            label="Check again"
            description="Read the review again after fixing what stands in the way."
            disabled={pending !== null}
            onPress={() => void refresh()}
          />
        </ListSection>
      ) : null}
    </AssistantPage>
  );
}

import {
  beginWorkDraft,
  beginWorkRelationshipDraft,
  editWorkDraft,
  normalizeWorkLabels,
  parseWorkLabelFilter,
  rebaseWorkDraft,
  settleWorkDraft,
  workDraftChanged,
  workDraftConflictReady,
  workDraftPatch,
  type WorkRelationshipField,
  workRelationshipPatch,
  workRelationshipText,
  type WorkWriteOutcome,
  workWriteOutcome,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId } from "@t3tools/contracts";
import type { WorkItemDetail, WorkItemPatch } from "@t3tools/contracts/fd/work-management";
import { type StaticScreenProps, useNavigation } from "@react-navigation/native";
import { msg, T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListSection } from "../../components/ui/ListSection";
import { Notice } from "../../components/ui/Notice";
import { useDebouncedValue } from "../../state/queries";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { Field, Rows, WorkSheet } from "./shared";
import { useWorkItem, workCommands, workEnvironment, type WorkItemParams } from "./state";

export type WorkEditField = "title" | "body" | "assignee" | "labels" | WorkRelationshipField;

export type WorkEditParams = WorkItemParams & { readonly field: WorkEditField };

const TITLES: Record<WorkEditField, string> = {
  title: msg("Edit title"),
  body: msg("Edit description"),
  assignee: msg("Change assignee"),
  labels: msg("Edit labels"),
  parent: msg("Change parent"),
  blockedBy: msg("Change blockers"),
};

/** Edits one field of a Work item. Every save is guarded by the revision the sheet opened on. */
export function WorkEditSheet({ route }: StaticScreenProps<WorkEditParams>) {
  const { field, environmentId } = route.params;
  const { item, query } = useWorkItem(route.params);
  const gt = useGT();
  const m = useMessages();
  if (item === null) {
    return (
      <WorkSheet title={m(TITLES[field])}>
        {query.error === null ? (
          <View className="items-center py-8">
            <AppActivityIndicator colorClassName="accent-icon" />
          </View>
        ) : (
          <ErrorBanner message={gt("Couldn't load this item: {error}", { error: query.error })} />
        )}
      </WorkSheet>
    );
  }
  const props = { environmentId, item, reload: query.refresh };
  switch (field) {
    case "title":
    case "body":
      return <TextSheet {...props} field={field} />;
    case "assignee":
      return <AssigneeSheet {...props} />;
    case "labels":
      return <LabelsSheet {...props} />;
    case "parent":
    case "blockedBy":
      return <RelationshipSheet {...props} field={field} />;
  }
}

interface SheetProps {
  readonly environmentId: EnvironmentId;
  readonly item: WorkItemDetail;
  readonly reload: () => void;
}

/** A field write that reports its failure; a stale one reloads the item so the owner sees why. */
function useItemUpdate({ environmentId, item, reload }: SheetProps) {
  const gt = useGT();
  const updateItem = useAtomCommand(workCommands.updateItem);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const update = async (patch: Omit<WorkItemPatch, "ref">): Promise<WorkWriteOutcome<unknown>> => {
    setPending(true);
    const outcome = workWriteOutcome(
      await updateItem({ environmentId, input: { ref: item.ref, ...patch } }),
    );
    setPending(false);
    if (outcome._tag === "failed") setError(outcome.message);
    else if (outcome._tag === "stale") {
      setError(
        gt("{key} changed since it was loaded. It has been reloaded; try again.", {
          key: item.key,
        }),
      );
      reload();
    } else setError(null);
    return outcome;
  };
  return { update, pending, error };
}

/**
 * A title or description edit. A stale save keeps the text and shows the current version once it
 * has reloaded; the owner then reapplies their edit on top of it or discards it.
 */
function TextSheet({
  environmentId,
  item,
  reload,
  field,
}: SheetProps & { field: "title" | "body" }) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const updateItem = useAtomCommand(workCommands.updateItem);
  const [draft, setDraft] = useState(() => beginWorkDraft(field, item));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const label = field === "title" ? gt("Title") : gt("Description");
  const current = field === "title" ? (draft.conflict?.current?.title ?? item.title) : item.body;
  const loaded = workDraftConflictReady(draft, item.revision);

  const save = async () => {
    if (!workDraftChanged(draft, item)) return navigation.goBack();
    setPending(true);
    setError(null);
    const outcome = workWriteOutcome(
      await updateItem({ environmentId, input: workDraftPatch(item.ref, draft) }),
    );
    setPending(false);
    if (outcome._tag === "success") return navigation.goBack();
    if (outcome._tag === "failed") setError(outcome.message);
    if (outcome._tag === "stale") reload();
    setDraft((previous) => settleWorkDraft(previous, outcome) ?? previous);
  };

  return (
    <WorkSheet
      title={m(TITLES[field])}
      subtitle={item.key}
      busy={pending}
      footer={
        <Button
          fullWidth
          tone="contrast"
          label={pending ? gt("Saving…") : gt("Save")}
          loading={pending}
          disabled={draft.conflict !== null || (field === "title" && draft.value.trim() === "")}
          onPress={() => void save()}
        />
      }
    >
      <Field label={label} {...(field === "body" ? { hint: gt("Markdown is supported.") } : {})}>
        <AppTextInput
          accessibilityLabel={label}
          className={field === "body" ? "min-h-48" : undefined}
          multiline={field === "body"}
          textAlignVertical={field === "body" ? "top" : "center"}
          autoFocus
          value={draft.value}
          onChangeText={(value) => setDraft((previous) => editWorkDraft(previous, value))}
        />
      </Field>
      {draft.conflict !== null ? (
        <View className="gap-3">
          <Notice
            icon="exclamationmark.triangle"
            message={`${gt("{key} changed while you were editing.", { key: item.key })} ${
              loaded
                ? gt("Current version: {current}", {
                    current: current.trim().length === 0 ? gt("(empty)") : current,
                  })
                : gt("Loading the current version…")
            }`}
          />
          <View className="flex-row gap-3">
            <Button
              size="compact"
              label={gt("Reapply my edit")}
              disabled={!loaded}
              onPress={() => setDraft((previous) => rebaseWorkDraft(previous, item.revision))}
            />
            <Button
              size="compact"
              tone="text"
              label={gt("Discard my edit")}
              onPress={() => navigation.goBack()}
            />
          </View>
        </View>
      ) : null}
      {error ? <ErrorBanner message={error} /> : null}
    </WorkSheet>
  );
}

/**
 * Picks the assignee. Sources that know their people are searched as the owner types; Markdown
 * takes free text.
 */
function AssigneeSheet(props: SheetProps) {
  const { environmentId, item } = props;
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const { update, pending, error } = useItemUpdate(props);
  const [search, setSearch] = useState("");
  const term = useDebouncedValue(search.trim(), 250);
  const knowsPeople = item.capabilities.people;
  const people = useEnvironmentQuery(
    knowsPeople
      ? workEnvironment.people({
          environmentId,
          input: { sourceId: item.ref.sourceId, query: term, itemId: item.ref.itemId },
        })
      : null,
  );
  const choose = async (assignee: string | null) => {
    const outcome = await update({ assignee });
    if (outcome._tag === "success") navigation.goBack();
  };
  const freeText = search.trim();
  const found = people.data?.people ?? [];
  return (
    <WorkSheet
      title={m(TITLES.assignee)}
      subtitle={item.key}
      busy={pending}
      footer={
        knowsPeople ? undefined : (
          <Button
            fullWidth
            tone="contrast"
            label={
              pending ? gt("Assigning…") : gt("Assign", { $context: "verb, assigns the work item" })
            }
            loading={pending}
            disabled={freeText.length === 0}
            onPress={() => void choose(freeText)}
          />
        )
      }
    >
      <Field label={knowsPeople ? gt("Find a person") : gt("Assignee")}>
        <AppTextInput
          accessibilityLabel={knowsPeople ? gt("Find a person") : gt("Assignee")}
          placeholder={
            knowsPeople
              ? gt("Name or email")
              : (item.assignee?.label ?? gt("Name", { $context: "placeholder, a person's name" }))
          }
          value={search}
          autoFocus
          autoCapitalize="none"
          autoCorrect={false}
          onChangeText={setSearch}
        />
      </Field>
      {knowsPeople ? (
        people.error !== null ? (
          <ErrorBanner message={gt("Couldn't search people: {error}", { error: people.error })} />
        ) : found.length > 0 ? (
          <ListSection>
            <Rows>
              {found.map((person) => (
                <ListChoiceRow
                  key={person.id}
                  label={person.label}
                  selected={person.id === item.assignee?.id}
                  onPress={() => void choose(person.id)}
                />
              ))}
            </Rows>
          </ListSection>
        ) : (
          <Text className="px-1 text-sm text-foreground-muted">
            {people.isPending || people.data === null ? gt("Searching…") : gt("No one matches.")}
          </Text>
        )
      ) : null}
      {item.assignee !== null ? (
        <Button
          tone="text"
          label={gt("Unassign {person}", { person: item.assignee.label })}
          onPress={() => void choose(null)}
        />
      ) : null}
      {error ? <ErrorBanner message={error} /> : null}
    </WorkSheet>
  );
}

/** Labels change by add and remove, each written at once, so a remote edit is not overwritten. */
function LabelsSheet(props: SheetProps) {
  const { item } = props;
  const gt = useGT();
  const m = useMessages();
  const { update, pending, error } = useItemUpdate(props);
  const [text, setText] = useState("");
  const added = normalizeWorkLabels(parseWorkLabelFilter(text)).filter(
    (label) => !item.labels.includes(label),
  );
  const add = async () => {
    if (added.length === 0) return;
    const outcome = await update({ labels: { add: added, remove: [] } });
    if (outcome._tag === "success") setText("");
  };
  return (
    <WorkSheet title={m(TITLES.labels)} subtitle={item.key} busy={pending}>
      <Field label={gt("Add a label")} hint={gt("Separate several labels with commas.")}>
        <View className="flex-row items-center gap-2">
          <View className="min-w-0 flex-1">
            <AppTextInput
              accessibilityLabel={gt("Add a label")}
              placeholder={gt("Label", { $context: "noun, a work item label" })}
              value={text}
              autoFocus
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="done"
              onChangeText={setText}
              onSubmitEditing={() => void add()}
            />
          </View>
          <Button
            size="compact"
            label={gt("Add", { $context: "verb, adds a label" })}
            disabled={added.length === 0}
            onPress={() => void add()}
          />
        </View>
      </Field>
      {item.labels.length === 0 ? (
        <Text className="px-1 text-sm text-foreground-muted">
          <T>This item has no labels.</T>
        </Text>
      ) : (
        <Field label={gt("Labels")} hint={gt("Tap a label to remove it.")}>
          <View className="flex-row flex-wrap gap-2">
            {item.labels.map((label) => (
              <Chip
                key={label}
                label={label}
                trailingIcon="xmark"
                accessibilityLabel={gt("Remove label {label}", { label })}
                onPress={() => void update({ labels: { add: [], remove: [label] } })}
              />
            ))}
          </View>
        </Field>
      )}
      {error ? <ErrorBanner message={error} /> : null}
    </WorkSheet>
  );
}

/**
 * Parent and blocked-by edits. The draft keeps the revision it was opened at, so a save from an
 * older view fails as stale instead of replacing a blocker set someone changed meanwhile.
 */
function RelationshipSheet(props: SheetProps & { field: WorkRelationshipField }) {
  const { item, field } = props;
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const { update, pending, error } = useItemUpdate(props);
  const [draft, setDraft] = useState(() => beginWorkRelationshipDraft(item, field));
  const [invalid, setInvalid] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const label =
    field === "parent" ? gt("Parent", { $context: "parent work item" }) : gt("Blocked by");
  const current = workRelationshipText(item, field);
  const newer = item.revision !== draft.baseRevision;
  const save = async () => {
    const planned = workRelationshipPatch(draft);
    if ("invalid" in planned) return setInvalid(planned.invalid);
    setInvalid(null);
    const outcome = await update(planned.patch);
    if (outcome._tag === "success") navigation.goBack();
    if (outcome._tag === "stale") setConflict(true);
  };
  return (
    <WorkSheet
      title={m(TITLES[field])}
      subtitle={item.key}
      busy={pending}
      footer={
        <Button
          fullWidth
          tone="contrast"
          label={pending ? gt("Saving…") : gt("Save")}
          loading={pending}
          disabled={conflict}
          onPress={() => void save()}
        />
      }
    >
      <Field
        label={label}
        hint={
          field === "parent"
            ? gt("One item id from the same source. Leave empty for no parent.")
            : gt("Item ids from the same source, separated by commas.")
        }
      >
        <AppTextInput
          accessibilityLabel={label}
          placeholder={field === "parent" ? gt("Item id") : gt("Item ids")}
          value={draft.value}
          autoFocus
          autoCapitalize="none"
          autoCorrect={false}
          onChangeText={(value) => setDraft({ ...draft, value })}
        />
      </Field>
      {invalid ? <ErrorBanner message={invalid} /> : null}
      {conflict ? (
        <View className="gap-3">
          <Notice
            icon="exclamationmark.triangle"
            message={
              newer
                ? gt("{key} changed while you were editing. Now: {current}", {
                    key: item.key,
                    current:
                      current.length === 0
                        ? gt("none", { $context: "no related work items" })
                        : current,
                  })
                : gt("{key} changed while you were editing. Loading it…", { key: item.key })
            }
          />
          <View className="flex-row gap-3">
            <Button
              size="compact"
              label={gt("Reapply my edit")}
              disabled={!newer}
              onPress={() => {
                setDraft({ ...draft, baseRevision: item.revision });
                setConflict(false);
              }}
            />
            <Button
              size="compact"
              tone="text"
              label={gt("Discard my edit")}
              onPress={() => navigation.goBack()}
            />
          </View>
        </View>
      ) : error ? (
        <ErrorBanner message={error} />
      ) : null}
    </WorkSheet>
  );
}

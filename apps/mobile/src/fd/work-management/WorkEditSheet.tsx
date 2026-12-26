import {
  beginWorkDraft,
  editWorkDraft,
  normalizeWorkLabels,
  parseWorkLabelFilter,
  rebaseWorkDraft,
  settleWorkDraft,
  workDraftChanged,
  workDraftConflictReady,
  workDraftPatch,
  workItemStatus,
  type WorkRelationshipField,
  workVersionChoices,
  type WorkWriteOutcome,
  workWriteOutcome,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  WorkItemDetail,
  WorkItemId,
  WorkItemPatch,
  WorkItemSummary,
} from "@t3tools/contracts/fd/work-management";
import { type StaticScreenProps, useNavigation, usePreventRemove } from "@react-navigation/native";
import { msg, T, useGT, useMessages } from "gt-react-native";
import { useRef, useState } from "react";
import { View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import * as Dialog from "../../components/ui/Dialog";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListSection } from "../../components/ui/ListSection";
import { Notice } from "../../components/ui/Notice";
import { useDebouncedValue } from "../../state/queries";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { Field, Rows, WorkSheet } from "./shared";
import {
  useWorkItem,
  useWorkWritable,
  workCommands,
  workEnvironment,
  type WorkItemParams,
} from "./state";
import { useWorkStatusWorkflows, WorkStatusMark } from "./WorkStatusMark";
import { WorkTimeSheet } from "./WorkTimeSheet";

export type WorkEditField =
  | "title"
  | "body"
  | "assignee"
  | "labels"
  | "fixVersions"
  | "time"
  | WorkRelationshipField;

export type WorkEditParams = WorkItemParams & { readonly field: WorkEditField };

const TITLES: Record<WorkEditField, string> = {
  title: msg("Edit title"),
  body: msg("Edit description"),
  assignee: msg("Change assignee"),
  labels: msg("Edit labels"),
  fixVersions: msg("Fix versions"),
  time: msg("Time"),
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
          <View className="gap-3">
            <ErrorBanner message={gt`Couldn't load this item: ${{ error: query.error }}`} />
            <Button label={gt`Try again`} loading={query.isPending} onPress={query.refresh} />
          </View>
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
    case "fixVersions":
      return <FixVersionsSheet {...props} />;
    case "time":
      return <WorkTimeSheet environmentId={environmentId} item={item} />;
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
        gt`${{ key: item.key }} changed since it was loaded. It has been reloaded; try again.`,
      );
      reload();
    } else setError(null);
    return outcome;
  };
  return { update, pending, error };
}

/**
 * A title or description edit. A stale save keeps the text and shows the current version once it
 * has reloaded; the owner then reapplies their edit on top of it or discards it. Closing a changed
 * one, by Cancel, a swipe or Back, asks first.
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
  const label = field === "title" ? gt`Title` : gt`Description`;
  const current = field === "title" ? (draft.conflict?.current?.title ?? item.title) : item.body;
  const loaded = workDraftConflictReady(draft, item.revision);
  const leaving = useRef(false);
  const leave = () => {
    leaving.current = true;
    navigation.goBack();
  };
  usePreventRemove(workDraftChanged(draft, item), ({ data }) => {
    if (leaving.current) return navigation.dispatch(data.action);
    Dialog.alert(gt`Discard your edit?`, gt`Your changes to ${{ key: item.key }} are not saved.`, [
      { text: gt`Keep editing`, style: "cancel" },
      {
        text: gt`Discard edit`,
        style: "destructive",
        onPress: () => {
          leaving.current = true;
          navigation.dispatch(data.action);
        },
      },
    ]);
  });

  const save = async () => {
    if (!workDraftChanged(draft, item)) return navigation.goBack();
    setPending(true);
    setError(null);
    const outcome = workWriteOutcome(
      await updateItem({ environmentId, input: workDraftPatch(item.ref, draft) }),
    );
    setPending(false);
    if (outcome._tag === "success") return leave();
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
          label={pending ? gt`Saving…` : gt`Save`}
          loading={pending}
          disabled={draft.conflict !== null || (field === "title" && draft.value.trim() === "")}
          onPress={() => void save()}
        />
      }
    >
      <Field label={label} {...(field === "body" ? { hint: gt`Markdown is supported.` } : {})}>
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
            message={`${gt`${{ key: item.key }} changed while you were editing.`} ${
              loaded
                ? gt`Current version: ${{ current: current.trim().length === 0 ? gt`(empty)` : current }}`
                : gt`Loading the current version…`
            }`}
          />
          <View className="flex-row gap-3">
            <Button
              size="compact"
              label={gt`Reapply my edit`}
              disabled={!loaded}
              onPress={() => setDraft((previous) => rebaseWorkDraft(previous, item.revision))}
            />
            <Button size="compact" tone="text" label={gt`Discard my edit`} onPress={leave} />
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
              pending ? gt`Assigning…` : gt({ context: "verb, assigns the work item" })`Assign`
            }
            loading={pending}
            disabled={freeText.length === 0}
            onPress={() => void choose(freeText)}
          />
        )
      }
    >
      <Field label={knowsPeople ? gt`Find a person` : gt`Assignee`}>
        <AppTextInput
          accessibilityLabel={knowsPeople ? gt`Find a person` : gt`Assignee`}
          placeholder={
            knowsPeople
              ? gt`Name or email`
              : (item.assignee?.label ?? gt({ context: "placeholder, a person's name" })`Name`)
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
          <ErrorBanner message={gt`Couldn't search people: ${{ error: people.error }}`} />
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
            {people.isPending || people.data === null ? gt`Searching…` : gt`No one matches.`}
          </Text>
        )
      ) : null}
      {item.assignee !== null ? (
        <Button
          tone="text"
          label={gt`Unassign ${{ person: item.assignee.label }}`}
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
      <Field label={gt`Add a label`} hint={gt`Separate several labels with commas.`}>
        <View className="flex-row items-center gap-2">
          <View className="min-w-0 flex-1">
            <AppTextInput
              accessibilityLabel={gt`Add a label`}
              placeholder={gt({ context: "noun, a work item label" })`Label`}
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
            label={gt({ context: "verb, adds a label" })`Add`}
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
        <Field label={gt`Labels`} hint={gt`Tap a label to remove it.`}>
          <View className="flex-row flex-wrap gap-2">
            {item.labels.map((label) => (
              <Chip
                key={label}
                label={label}
                trailingIcon="xmark"
                accessibilityLabel={gt`Remove label ${{ label }}`}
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
 * Fix versions change by add and remove, as labels do. The project's unreleased versions are
 * offered as the owner types, and the typed name is created when no version has it.
 */
function FixVersionsSheet(props: SheetProps) {
  const { environmentId, item } = props;
  const gt = useGT();
  const m = useMessages();
  const { update, pending, error } = useItemUpdate(props);
  const createVersion = useAtomCommand(workCommands.createVersion);
  const canCreate = useWorkWritable(environmentId, workCommands.createVersion, "items.write");
  const [search, setSearch] = useState("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const versions = useEnvironmentQuery(
    workEnvironment.versions({ environmentId, input: { sourceId: item.ref.sourceId } }),
  );
  const current = item.fixVersions ?? [];
  const { choices, create } = workVersionChoices(versions.data?.versions ?? [], current, search);
  // Only once the versions are read, so a name the project has is never created again.
  const creatable = canCreate && versions.data ? create : null;

  const add = async (name: string) => {
    const outcome = await update({ fixVersions: { add: [name], remove: [] } });
    if (outcome._tag === "success") setSearch("");
  };

  const createAndAdd = async (name: string) => {
    setCreating(true);
    const outcome = workWriteOutcome(
      await createVersion({ environmentId, input: { sourceId: item.ref.sourceId, name } }),
    );
    setCreating(false);
    if (outcome._tag !== "success") {
      setCreateError(outcome._tag === "failed" ? outcome.message : null);
      return;
    }
    setCreateError(null);
    await add(outcome.value.name);
  };

  return (
    <WorkSheet title={m(TITLES.fixVersions)} subtitle={item.key} busy={pending || creating}>
      {current.length === 0 ? (
        <Text className="px-1 text-sm text-foreground-muted">
          <T>This item has no fix versions.</T>
        </Text>
      ) : (
        <Field label={gt`Fix versions`} hint={gt`Tap a version to remove it.`}>
          <View className="flex-row flex-wrap gap-2">
            {current.map((name) => (
              <Chip
                key={name}
                label={name}
                trailingIcon="xmark"
                accessibilityLabel={gt`Remove fix version ${{ version: name }}`}
                onPress={() => void update({ fixVersions: { add: [], remove: [name] } })}
              />
            ))}
          </View>
        </Field>
      )}
      <Field label={gt`Find a version`}>
        <AppTextInput
          accessibilityLabel={gt`Find a version`}
          placeholder={gt`Version name`}
          value={search}
          autoCapitalize="none"
          autoCorrect={false}
          onChangeText={setSearch}
        />
      </Field>
      {versions.error !== null ? (
        <ErrorBanner message={versions.error} />
      ) : versions.data === null ? (
        <View className="items-center py-4">
          <AppActivityIndicator colorClassName="accent-icon" />
        </View>
      ) : choices.length > 0 || creatable !== null ? (
        <ListSection>
          <Rows>
            {choices.map((version) => (
              <ListActionRow
                key={version.id}
                icon="plus"
                label={version.name}
                {...(version.releaseDate === null ? {} : { description: version.releaseDate })}
                onPress={() => void add(version.name)}
              />
            ))}
            {creatable !== null ? (
              <ListActionRow
                icon="plus"
                label={gt`Create ${{ version: creatable }}`}
                loading={creating}
                onPress={() => void createAndAdd(creatable)}
              />
            ) : null}
          </Rows>
        </ListSection>
      ) : (
        <Text className="px-1 text-sm text-foreground-muted">
          <T>No unreleased version matches.</T>
        </Text>
      )}
      {createError ? <ErrorBanner message={createError} /> : null}
      {error ? <ErrorBanner message={error} /> : null}
    </WorkSheet>
  );
}

/**
 * Parent and blocked-by: the item's links as chips that remove that one link, and a search of the
 * source by key or title whose rows add one at once. A parent picked replaces the one there. Each
 * write is guarded by the revision on screen, or the one the last write left until it shows.
 */
function RelationshipSheet(props: SheetProps & { field: WorkRelationshipField }) {
  const { environmentId, item, field } = props;
  const gt = useGT();
  const m = useMessages();
  const { update, pending, error } = useItemUpdate(props);
  const [written, setWritten] = useState<{
    readonly from: string;
    readonly summary: WorkItemSummary;
  } | null>(null);
  const shown = written !== null && written.from === item.revision ? written.summary : item;
  const linked: ReadonlyArray<WorkItemId> =
    field === "parent" ? (shown.parent === null ? [] : [shown.parent]) : shown.blockedBy;
  const [search, setSearch] = useState("");
  const term = useDebouncedValue(search.trim(), 250);
  const list = useEnvironmentQuery(
    workEnvironment.list({
      environmentId,
      input: {
        sourceId: item.ref.sourceId,
        limit: 30,
        ...(term.length === 0 ? {} : { search: term }),
      },
    }),
  );
  const excluded = new Set<string>([item.ref.itemId, ...linked]);
  const found = (list.data?.items ?? []).filter((entry) => !excluded.has(entry.ref.itemId));
  const workflow =
    useWorkStatusWorkflows(environmentId, [item.ref.sourceId]).get(item.ref.sourceId) ?? null;
  const keyOf = (itemId: WorkItemId) =>
    item.related?.find((entry) => entry.itemId === itemId)?.key ??
    (item.parentSummary && itemId === item.parent ? item.parentSummary.key : itemId);

  const write = async (next: ReadonlyArray<WorkItemId>) => {
    const outcome = await update(
      field === "parent"
        ? { parent: next[0] ?? null, expectedRevision: shown.revision }
        : { blockedBy: [...next], expectedRevision: shown.revision },
    );
    if (outcome._tag === "success") {
      setWritten({ from: item.revision, summary: outcome.value as WorkItemSummary });
    }
  };
  const add = (itemId: WorkItemId) =>
    void write(field === "parent" ? [itemId] : [...linked.filter((id) => id !== itemId), itemId]);
  const remove = (itemId: WorkItemId) => void write(linked.filter((id) => id !== itemId));

  return (
    <WorkSheet title={m(TITLES[field])} subtitle={item.key} busy={pending}>
      {linked.length === 0 ? (
        <Text className="px-1 text-sm text-foreground-muted">
          {field === "parent" ? <T>This item has no parent.</T> : <T>Nothing blocks this item.</T>}
        </Text>
      ) : (
        <Field
          label={field === "parent" ? gt({ context: "parent work item" })`Parent` : gt`Blocked by`}
          hint={gt`Tap an item to remove it.`}
        >
          <View className="flex-row flex-wrap gap-2">
            {linked.map((itemId) => (
              <Chip
                key={itemId}
                label={keyOf(itemId)}
                trailingIcon="xmark"
                accessibilityLabel={
                  field === "parent"
                    ? gt`Remove parent ${{ key: keyOf(itemId) }}`
                    : gt`Remove blocker ${{ key: keyOf(itemId) }}`
                }
                disabled={pending}
                onPress={() => remove(itemId)}
              />
            ))}
          </View>
        </Field>
      )}
      <Field label={gt`Find an item by key or title`}>
        <AppTextInput
          accessibilityLabel={gt`Find an item by key or title`}
          placeholder={gt`Key or title`}
          value={search}
          autoCapitalize="none"
          autoCorrect={false}
          onChangeText={setSearch}
        />
      </Field>
      {error ? <ErrorBanner message={error} /> : null}
      {list.error !== null ? (
        <ErrorBanner message={gt`Couldn't read items: ${{ error: list.error }}`} />
      ) : list.data === null ? (
        <View className="items-center py-4">
          <AppActivityIndicator colorClassName="accent-icon" />
        </View>
      ) : found.length > 0 ? (
        <ListSection>
          <Rows>
            {found.map((entry) => (
              <ListActionRow
                key={entry.ref.itemId}
                leading={
                  <WorkStatusMark status={workItemStatus(entry)} workflow={workflow} size={20} />
                }
                label={entry.title}
                description={entry.key}
                disabled={pending}
                onPress={() => add(entry.ref.itemId)}
              />
            ))}
          </Rows>
        </ListSection>
      ) : (
        <Text className="px-1 text-sm text-foreground-muted">
          <T>No item matches.</T>
        </Text>
      )}
    </WorkSheet>
  );
}

import {
  workNewItemBody,
  workWorkflowQuery,
  workVersionCountChanges,
  workWriteOutcome,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  isWorkEstimate,
  type WorkItemSummary,
  type WorkSource,
  type WorkSourceId,
} from "@t3tools/contracts/fd/work-management";
import { XIcon } from "lucide-react";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  type ComponentType,
  type KeyboardEvent,
  type ReactNode,
  useId,
  useRef,
  useState,
} from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { Textarea } from "../../components/ui/textarea";
import { isMacPlatform, randomUUID } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { type CreateWorkItemAssignee, createWorkItemInput } from "./createWorkItemInput";
import { WorkPriorityMark, workCommandError } from "./shared";
import { useWorkSupport, workCommands, workEnvironment } from "./state";
import { useWorkToasts } from "./useWorkToasts";
import { holdVersionCounts } from "./versionCounts";
import { byTypeName } from "./WorkFilterMenu";
import { type WorkVersionDraft, WorkVersionPicker } from "./WorkFixVersions";
import { WorkPersonPicker, workPriorityChoices, workPriorityLabel } from "./WorkItemFields";
import { WorkLabelPicker } from "./WorkLabelPicker";

/** The Type choice that leaves the issue type to the source. */
const DEFAULT_TYPE = "";
// About six lines; a fixed height keeps the dialog and the fields below still while typing.
const DESCRIPTION_HEIGHT = "calc(6lh + 2 * (var(--spacing) * 1.5 - 1px))";
const NO_LABELS: ReadonlyMap<string, number> = new Map();

/** A second way to finish the dialog that another feature offers beside Create. */
export interface CreateWorkItemFinish {
  readonly label: string;
  /** Added to the typed labels in the one create call. */
  readonly labels: ReadonlyArray<string>;
  /** Runs once the item exists, after the dialog closes, and reports its own failure. */
  readonly afterCreate?: (item: WorkItemSummary) => Promise<void>;
}

/** Hands `children` the finish another feature offers for the source, or null. The route passes it in. */
export type CreateWorkItemAction = ComponentType<{
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly source: WorkSource;
  readonly children: (finish: CreateWorkItemFinish | null) => ReactNode;
}>;

/** What a Jira item starts with when the dialog opens, such as the list's one version filter. */
export interface CreateWorkItemDefaults {
  readonly type?: string | undefined;
  readonly fixVersion?: string | undefined;
  /** The list's one assignee; a person is taken only in the source whose id names them. */
  readonly assignee?:
    | { readonly kind: "me" }
    | {
        readonly kind: "person";
        readonly sourceId: WorkSourceId;
        readonly id: string;
        readonly label: string;
      }
    | undefined;
}

/** What was typed into a dialog closed without Create or Cancel. */
interface CreateWorkItemDraft {
  readonly title: string;
  readonly typedBody: string | null;
  readonly labels: ReadonlyArray<string>;
  /** The chosen priority's value among `workPriorityChoices`. */
  readonly priority: string;
  readonly type: string;
  readonly fixVersions: ReadonlyArray<string>;
  readonly estimate: string;
  readonly assignee: CreateWorkItemAssignee;
}

/** Drafts per source for the session, so a stray Escape or click outside loses nothing. */
const drafts = new Map<string, CreateWorkItemDraft>();
const draftKey = (environmentId: EnvironmentId, source: WorkSource) =>
  `${environmentId}:${source.sourceId}`;

/** The assignee a new item starts with: the list's Me or person, else the source's default. */
const defaultAssignee = (
  defaults: CreateWorkItemDefaults | undefined,
  source: WorkSource | null,
): CreateWorkItemAssignee => {
  const assignee = defaults?.assignee;
  if (assignee?.kind === "me") return assignee;
  if (assignee?.kind === "person" && assignee.sourceId === source?.sourceId) {
    return { kind: "person", id: assignee.id, label: assignee.label };
  }
  return { kind: "default" };
};

/**
 * Creates an item in one source; cancel the item later instead of deleting it. On Jira, a chosen
 * type goes with the create, and fix versions and estimate are written straight after it, behind
 * the closed dialog: one of those that fails is reported and leaves the item created.
 */
export function CreateWorkItemDialog({
  environmentId,
  projectId,
  source,
  defaults,
  labelSuggestions = NO_LABELS,
  action: Action,
  onOpenChange,
  onCreated,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  source: WorkSource | null;
  defaults?: CreateWorkItemDefaults | undefined;
  /** The labels the source's loaded items carry, with how many carry each. */
  labelSuggestions?: ReadonlyMap<string, number> | undefined;
  action?: CreateWorkItemAction | undefined;
  onOpenChange: (open: boolean) => void;
  onCreated: (item: WorkItemSummary) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const fieldId = useId();
  const toasts = useWorkToasts();
  const create = useAtomCommand(workCommands.createItem);
  const update = useAtomCommand(workCommands.updateItem);
  const setEstimate = useAtomCommand(workCommands.setEstimate);
  const createVersion = useAtomCommand(workCommands.createVersion);
  const support = useWorkSupport().get(environmentId);
  const features = support?.features;
  const mac = typeof navigator !== "undefined" && isMacPlatform(navigator.platform);
  const startDraft = (): CreateWorkItemDraft =>
    (source === null ? undefined : drafts.get(draftKey(environmentId, source))) ?? {
      title: "",
      typedBody: null,
      labels: [],
      priority: "none",
      type: defaults?.type ?? DEFAULT_TYPE,
      fixVersions: defaults?.fixVersion === undefined ? [] : [defaults.fixVersion],
      estimate: "",
      assignee: defaultAssignee(defaults, source),
    };
  const [initial] = useState(startDraft);
  const [title, setTitle] = useState(initial.title);
  // Null until typed in, so the description shows the source's item template.
  const [typedBody, setTypedBody] = useState(initial.typedBody);
  const [labels, setLabels] = useState(initial.labels);
  const [priority, setPriority] = useState<string>(initial.priority);
  const [type, setType] = useState(initial.type);
  const [fixVersions, setFixVersions] = useState(initial.fixVersions);
  // A version the picker is creating in the project, added once it exists.
  const [creatingVersion, setCreatingVersion] = useState<string | null>(null);
  const [estimate, setEstimateText] = useState(initial.estimate);
  const [assignee, setAssignee] = useState(initial.assignee);
  const [requestId, setRequestId] = useState(() => randomUUID());
  // Which button's create is running, so only that one says so.
  const [pending, setPending] = useState<"create" | "finish" | null>(null);
  // Set on the press itself, so a second press before the pending render starts nothing.
  const submitting = useRef(false);
  const [error, setError] = useState<string | null>(null);

  const [formSource, setFormSource] = useState(source);
  if (source !== formSource) {
    setFormSource(source);
    if (source !== null) {
      const next = startDraft();
      // A switch to another source keeps a typed description; an open starts from its draft.
      if (formSource === null) setTypedBody(next.typedBody);
      setTitle(next.title);
      setLabels(next.labels);
      setPriority(next.priority);
      setType(next.type);
      setFixVersions(next.fixVersions);
      setCreatingVersion(null);
      setEstimateText(next.estimate);
      setAssignee(next.assignee);
      setError(null);
      setRequestId(randomUUID());
    }
  }

  const body = workNewItemBody(typedBody, source);
  const removeLabel = (label: string) =>
    setLabels((current) => current.filter((other) => other !== label));
  const canLabel = source?.capabilities.fields.includes("labels") ?? false;
  const canPrioritize = source?.capabilities.fields.includes("priority") ?? false;
  // A source that names people by free text, as Markdown does, keeps its own default.
  const canAssign =
    (source?.capabilities.fields.includes("assignee") ?? false) &&
    source?.capabilities.people === true;
  const jira = source?.kind === "jira";
  const canType = jira && features?.has("sources.types") === true;
  const canVersion = jira && (source?.capabilities.fields.includes("fixVersions") ?? false);
  const canEstimate = jira && features?.has("items.time") === true;
  const types = useEnvironmentQuery(
    canType && source !== null
      ? workEnvironment.types({ environmentId, input: { sourceId: source.sourceId } })
      : null,
  );
  // A type the list filters by stays a choice while the project's types load or if it lacks it.
  const typeChoices = [
    ...new Set([...(types.data?.types ?? []), ...(type === DEFAULT_TYPE ? [] : [type])]),
  ].toSorted(byTypeName);
  const defaultTypeName = types.data?.defaultType;
  const defaultTypeLabel =
    defaultTypeName === undefined
      ? gt`Project default`
      : gt({ context: "the issue type a new work item gets when none is chosen" })`${{
          type: defaultTypeName,
        }} (default)`;
  const workflow = useEnvironmentQuery(
    canPrioritize && source !== null && workWorkflowQuery(support, source.sourceId) !== undefined
      ? workEnvironment.workflow({ environmentId, input: { sourceId: source.sourceId } })
      : null,
  );
  const priorityScheme = workflow.data?.priorities ?? null;
  // No priority leads here, as a new item starts with none.
  const offered = workPriorityChoices(priorityScheme);
  const none = offered.find((choice) => choice.value === "none");
  const priorityChoices = [
    ...(none === undefined ? [] : [none]),
    ...offered.filter((choice) => choice !== none),
  ];
  // A choice the source no longer offers, or one made before its priorities loaded, is none.
  const chosenPriority = priorityChoices.find((choice) => choice.value === priority) ?? none;
  const estimateText = estimate.trim();
  const estimateInvalid = estimateText !== "" && !isWorkEstimate(estimateText);

  const addVersion = (name: string) =>
    setFixVersions((current) => (current.includes(name) ? current : [...current, name]));
  const createAndAddVersion = async ({ name, releaseDate }: WorkVersionDraft) => {
    if (source === null) return;
    setCreatingVersion(name);
    const outcome = workWriteOutcome(
      await createVersion({
        environmentId,
        input: {
          sourceId: source.sourceId,
          name,
          ...(releaseDate === "" ? {} : { releaseDate }),
        },
      }),
    );
    setCreatingVersion(null);
    if (outcome._tag === "success") addVersion(outcome.value.name);
    else if (outcome._tag === "failed") setError(outcome.message);
  };

  /** The created item's versions and estimate, each written on its own; a failure is reported. */
  const writeAfterCreate = async (
    created: WorkItemSummary,
    settleCounts: (succeeded: boolean) => void,
  ): Promise<WorkItemSummary> => {
    let item = created;
    if (canVersion && fixVersions.length > 0) {
      const result = await update({
        environmentId,
        input: { ref: item.ref, fixVersions: { add: [...fixVersions], remove: [] } },
      });
      settleCounts(result._tag === "Success");
      if (result._tag === "Success") item = result.value;
      else
        toasts.add({
          type: "error",
          title: gt`${{ key: item.key }} was created without its fix version`,
          description: workCommandError(result),
        });
    }
    if (canEstimate && estimateText !== "") {
      const result = await setEstimate({
        environmentId,
        input: { ref: item.ref, estimate: estimateText },
      });
      if (result._tag !== "Success")
        toasts.add({
          type: "error",
          title: gt`${{ key: item.key }} was created without its estimate`,
          description: workCommandError(result),
        });
    }
    return item;
  };

  const submit = async (finish: CreateWorkItemFinish | null) => {
    if (submitting.current || source === null || title.trim().length === 0) return;
    if (canEstimate && estimateInvalid) {
      setError(gt`Write the estimate as a duration such as 4h, 1d 4h or 30m.`);
      return;
    }
    submitting.current = true;
    setPending(finish === null ? "create" : "finish");
    // A version line counts the item from the press until its versions are written.
    const settleCounts = holdVersionCounts(
      environmentId,
      source.sourceId,
      workVersionCountChanges(
        { status: "todo" },
        { fixVersions: { add: canVersion ? fixVersions : [], remove: [] } },
      ),
    );
    const result = await create({
      environmentId,
      input: createWorkItemInput({
        sourceId: source.sourceId,
        title,
        body,
        labels,
        addedLabels: finish?.labels ?? [],
        priority: chosenPriority?.patch.priority ?? "none",
        ...(chosenPriority?.patch.nativePriority
          ? { nativePriority: chosenPriority.patch.nativePriority }
          : {}),
        ...(canType ? { type } : {}),
        ...(canAssign ? { assignee } : {}),
        clientRequestId: requestId,
      }),
    });
    submitting.current = false;
    setPending(null);
    if (result._tag !== "Success") {
      settleCounts(false);
      setError(workCommandError(result));
      return;
    }
    const requestedVersions = canVersion ? fixVersions : [];
    drafts.delete(draftKey(environmentId, source));
    onOpenChange(false);
    // Listed with the versions being written, so a list filtered by one of them keeps showing it.
    onCreated(
      requestedVersions.length === 0
        ? result.value
        : {
            ...result.value,
            fixVersions: [...new Set([...(result.value.fixVersions ?? []), ...requestedVersions])],
          },
    );
    const item = await writeAfterCreate(result.value, settleCounts);
    await finish?.afterCreate?.(item);
  };
  const blocked = pending !== null || creatingVersion !== null || title.trim().length === 0;
  /** Cancel forgets what was typed; any other close keeps it for the next open of this source. */
  const close = (keep: boolean) => {
    if (source !== null) {
      const key = draftKey(environmentId, source);
      const typed = title !== "" || typedBody !== null || labels.length > 0 || estimate !== "";
      if (keep && typed) {
        drafts.set(key, {
          title,
          typedBody,
          labels,
          priority,
          type,
          fixVersions,
          estimate,
          assignee,
        });
      } else drafts.delete(key);
    }
    onOpenChange(false);
  };
  /** Cmd+Enter (Ctrl+Enter off Mac) anywhere creates the item; `plain` takes a bare Enter too. */
  const createOnEnter = (plain: boolean) => (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    const bare = !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey;
    if (!(mac ? event.metaKey : event.ctrlKey) && !(plain && bare)) return;
    event.preventDefault();
    event.stopPropagation();
    if (!blocked) void submit(null);
  };
  const creatingLabel = gt`Creating…`;
  const footer = (finish: CreateWorkItemFinish | null) => (
    <DialogFooter>
      <span className="hidden self-center text-muted-foreground text-xs sm:me-auto sm:inline">
        <T context="keyboard shortcut hint beside the Create button of a new work item">
          <Var>{mac ? "⌘ Enter" : "Ctrl Enter"}</Var> to create
        </T>
      </span>
      <Button size="sm" variant="outline" disabled={pending !== null} onClick={() => close(false)}>
        <T>Cancel</T>
      </Button>
      <Button
        size="sm"
        variant={finish === null ? "default" : "outline"}
        disabled={blocked}
        onClick={() => void submit(null)}
      >
        {pending === "create"
          ? creatingLabel
          : gt({ context: "button that creates a work item" })`Create`}
      </Button>
      {finish === null ? null : (
        <Button size="sm" disabled={blocked} onClick={() => void submit(finish)}>
          {pending === "finish" ? creatingLabel : finish.label}
        </Button>
      )}
    </DialogFooter>
  );

  return (
    <Dialog
      open={source !== null}
      onOpenChange={(next) => {
        if (pending !== null) return;
        if (next) onOpenChange(true);
        else close(true);
      }}
    >
      <DialogPopup className="max-w-lg" onKeyDown={createOnEnter(false)}>
        <DialogHeader>
          <DialogTitle>
            <T>New item</T>
          </DialogTitle>
          <DialogDescription>
            <T context="the work source the new item is created in">
              In <Var>{source?.label}</Var>.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor={`${fieldId}-title`}>
                {gt({ context: "work item title field" })`Title`}
              </Label>
              <Input
                id={`${fieldId}-title`}
                value={title}
                autoFocus
                onKeyDown={createOnEnter(true)}
                onChange={(event) => setTitle(event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${fieldId}-description`}>{gt`Description (Markdown)`}</Label>
              <Textarea
                id={`${fieldId}-description`}
                rows={6}
                style={{ height: DESCRIPTION_HEIGHT }}
                value={body}
                onChange={(event) => setTypedBody(event.target.value)}
              />
            </div>
            {canAssign && source !== null ? (
              <div className="flex items-center gap-2">
                <Label>{gt`Assignee`}</Label>
                <WorkPersonPicker
                  environmentId={environmentId}
                  sourceId={source.sourceId}
                  searchable
                  chosen={
                    assignee.kind === "person" ? { id: assignee.id, label: assignee.label } : null
                  }
                  label={
                    assignee.kind === "me"
                      ? gt`Me`
                      : assignee.kind === "unassigned"
                        ? gt`Unassigned`
                        : assignee.kind === "person"
                          ? assignee.label
                          : gt({
                              context: "the assignee a new work item gets when none is chosen",
                            })`Default`
                  }
                  choices={[
                    {
                      key: "me",
                      label: gt`Me`,
                      chosen: assignee.kind === "me",
                      onSelect: () => setAssignee({ kind: "me" }),
                    },
                    {
                      key: "unassigned",
                      label: gt`Unassigned`,
                      chosen: assignee.kind === "unassigned",
                      onSelect: () => setAssignee({ kind: "unassigned" }),
                    },
                  ]}
                  onChoose={(person) =>
                    setAssignee(
                      person === null ? { kind: "unassigned" } : { kind: "person", ...person },
                    )
                  }
                />
              </div>
            ) : null}
            {canType || canEstimate ? (
              <div className="flex flex-wrap gap-3">
                {canType ? (
                  <div className="w-48 space-y-1.5">
                    <Label id={`${fieldId}-type`}>
                      <T context="work item issue type field">Type</T>
                    </Label>
                    <Select
                      items={[
                        { value: DEFAULT_TYPE, label: defaultTypeLabel },
                        ...typeChoices.map((name) => ({ value: name, label: name })),
                      ]}
                      value={type}
                      onValueChange={(value) => {
                        if (typeof value === "string") setType(value);
                      }}
                    >
                      <SelectTrigger aria-labelledby={`${fieldId}-type`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectPopup>
                        <SelectItem value={DEFAULT_TYPE}>{defaultTypeLabel}</SelectItem>
                        {typeChoices.map((name) => (
                          <SelectItem key={name} value={name}>
                            {name}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  </div>
                ) : null}
                {canEstimate ? (
                  <div className="w-32 space-y-1.5">
                    <Label htmlFor={`${fieldId}-estimate`}>
                      {gt({ context: "work item original estimate field" })`Estimate`}
                    </Label>
                    <Input
                      id={`${fieldId}-estimate`}
                      placeholder={gt({ context: "an example estimate" })`1d 4h`}
                      aria-invalid={estimateInvalid || undefined}
                      value={estimate}
                      onChange={(event) => setEstimateText(event.target.value)}
                    />
                  </div>
                ) : null}
              </div>
            ) : null}
            {canVersion && source !== null ? (
              <div
                className="flex min-w-0 flex-wrap items-center gap-2"
                role="group"
                aria-label={gt`Fix versions`}
              >
                <span className="shrink-0 text-muted-foreground text-xs">{gt`Fix versions`}</span>
                {fixVersions.map((name) => (
                  <Badge
                    key={name}
                    variant="secondary"
                    size="control"
                    render={
                      <button
                        type="button"
                        aria-label={gt`Remove fix version ${{ version: name }}`}
                        onClick={() =>
                          setFixVersions((current) => current.filter((other) => other !== name))
                        }
                      />
                    }
                  >
                    {name}
                    <XIcon aria-hidden />
                  </Badge>
                ))}
                {creatingVersion === null ? null : (
                  <span className="opacity-60" aria-busy="true">
                    <Badge variant="secondary">{creatingVersion}</Badge>
                  </span>
                )}
                <WorkVersionPicker
                  environmentId={environmentId}
                  sourceId={source.sourceId}
                  current={fixVersions}
                  onAdd={addVersion}
                  onRemove={(name) =>
                    setFixVersions((current) => current.filter((other) => other !== name))
                  }
                  onCreate={(draft) => void createAndAddVersion(draft)}
                />
              </div>
            ) : null}
            {canLabel ? (
              <div
                className="flex min-w-0 flex-wrap items-center gap-2"
                role="group"
                aria-label={gt({ context: "work item labels field" })`Labels`}
              >
                <span className="shrink-0 text-muted-foreground text-xs">
                  {gt({ context: "work item labels field" })`Labels`}
                </span>
                {labels.map((label) => (
                  <Badge
                    key={label}
                    variant="secondary"
                    size="control"
                    render={
                      <button
                        type="button"
                        aria-label={gt`Remove ${{ label }}`}
                        onClick={() => removeLabel(label)}
                      />
                    }
                  >
                    {label}
                    <XIcon aria-hidden />
                  </Badge>
                ))}
                <WorkLabelPicker
                  carried={labelSuggestions}
                  applied={labels}
                  canCreate
                  onAdd={(added) => setLabels((current) => [...new Set([...current, ...added])])}
                  onRemove={removeLabel}
                />
              </div>
            ) : null}
            {canPrioritize ? (
              <div className="w-40 space-y-1.5">
                <Label id={`${fieldId}-priority`}>
                  <T context="work item priority field">Priority</T>
                </Label>
                <Select
                  items={priorityChoices.map((choice) => ({
                    value: choice.value,
                    label: workPriorityLabel(choice.priority, messages),
                  }))}
                  value={chosenPriority?.value ?? "none"}
                  onValueChange={(value) => {
                    if (typeof value === "string") setPriority(value);
                  }}
                >
                  <SelectTrigger aria-labelledby={`${fieldId}-priority`}>
                    <SelectValue>
                      <span className="flex min-w-0 items-center gap-2">
                        <WorkPriorityMark
                          priority={chosenPriority?.priority ?? "none"}
                          scheme={priorityScheme}
                        />
                        <span className="truncate">
                          {workPriorityLabel(chosenPriority?.priority ?? { level: null }, messages)}
                        </span>
                      </span>
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {priorityChoices.map((choice) => (
                      <SelectItem key={choice.value} value={choice.value}>
                        <span className="flex min-w-0 items-center gap-2">
                          <WorkPriorityMark priority={choice.priority} scheme={priorityScheme} />
                          {workPriorityLabel(choice.priority, messages)}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            ) : null}
            {error ? <p className="text-destructive text-xs">{error}</p> : null}
          </div>
        </DialogPanel>
        {Action === undefined || source === null ? (
          footer(null)
        ) : (
          <Action environmentId={environmentId} projectId={projectId} source={source}>
            {footer}
          </Action>
        )}
      </DialogPopup>
    </Dialog>
  );
}

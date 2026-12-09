import { workNewItemBody } from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import type {
  WorkItemSummary,
  WorkPriority,
  WorkSource,
} from "@t3tools/contracts/fd/work-management";
import { T, useGT, useMessages, Var } from "gt-react";
import { type ComponentType, type ReactNode, useId, useState } from "react";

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
import { randomUUID } from "../../lib/utils";
import { useAtomCommand } from "../../state/use-atom-command";
import { createWorkItemInput } from "./createWorkItemInput";
import { workCommandError } from "./shared";
import { workCommands } from "./state";
import { PRIORITY_LABELS } from "./WorkItemFields";

const PRIORITY_CHOICES = ["none", "high", "medium", "low"] as const;
// About six lines; a fixed height keeps the dialog and the fields below still while typing.
const DESCRIPTION_HEIGHT = "calc(6lh + 2 * (var(--spacing) * 1.5 - 1px))";

/** A second way to finish the dialog that another feature offers beside Create. */
export interface CreateWorkItemFinish {
  readonly label: string;
  /** Added to the typed labels in the one create call. */
  readonly labels: ReadonlyArray<string>;
  /** Runs once the item exists, before the dialog closes, and reports its own failure. */
  readonly afterCreate?: (item: WorkItemSummary) => Promise<void>;
}

/** Hands `children` the finish another feature offers for the source, or null. The route passes it in. */
export type CreateWorkItemAction = ComponentType<{
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly source: WorkSource;
  readonly children: (finish: CreateWorkItemFinish | null) => ReactNode;
}>;

/** Creates an item in one source; cancel the item later instead of deleting it. */
export function CreateWorkItemDialog({
  environmentId,
  projectId,
  source,
  action: Action,
  onOpenChange,
  onCreated,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  source: WorkSource | null;
  action?: CreateWorkItemAction | undefined;
  onOpenChange: (open: boolean) => void;
  onCreated: (item: WorkItemSummary) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const fieldId = useId();
  const create = useAtomCommand(workCommands.createItem);
  const [title, setTitle] = useState("");
  // Null until typed in, so the description shows the source's item template.
  const [typedBody, setTypedBody] = useState<string | null>(null);
  const [labels, setLabels] = useState("");
  const [priority, setPriority] = useState<WorkPriority | "none">("none");
  const [requestId, setRequestId] = useState(() => randomUUID());
  // Which button's create is running, so only that one says so.
  const [pending, setPending] = useState<"create" | "finish" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [formSource, setFormSource] = useState(source);
  if (source !== formSource) {
    setFormSource(source);
    // A switch to another source keeps a typed description; a fresh open starts from the template.
    if (formSource === null) setTypedBody(null);
    if (source !== null) {
      setTitle("");
      setLabels("");
      setPriority("none");
      setError(null);
      setRequestId(randomUUID());
    }
  }

  const body = workNewItemBody(typedBody, source);
  const canLabel = source?.capabilities.fields.includes("labels") ?? false;
  const canPrioritize = source?.capabilities.fields.includes("priority") ?? false;

  const submit = async (finish: CreateWorkItemFinish | null) => {
    if (source === null || title.trim().length === 0) return;
    setPending(finish === null ? "create" : "finish");
    const result = await create({
      environmentId,
      input: createWorkItemInput({
        sourceId: source.sourceId,
        title,
        body,
        labels,
        addedLabels: finish?.labels ?? [],
        priority,
        clientRequestId: requestId,
      }),
    });
    if (result._tag === "Success") {
      await finish?.afterCreate?.(result.value);
      setPending(null);
      onOpenChange(false);
      onCreated(result.value);
    } else {
      setPending(null);
      setError(workCommandError(result));
    }
  };
  const blocked = pending !== null || title.trim().length === 0;
  const creatingLabel = gt`Creating…`;
  const footer = (finish: CreateWorkItemFinish | null) => (
    <DialogFooter>
      <Button
        size="sm"
        variant="outline"
        disabled={pending !== null}
        onClick={() => onOpenChange(false)}
      >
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
      onOpenChange={(next) => (pending !== null ? undefined : onOpenChange(next))}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>New work item</T>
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
            {canLabel || canPrioritize ? (
              <div className="flex flex-wrap gap-3">
                {canLabel ? (
                  <div className="min-w-48 flex-1 space-y-1.5">
                    <Label htmlFor={`${fieldId}-labels`}>
                      {gt({ context: "work item labels field" })`Labels`}
                    </Label>
                    <Input
                      id={`${fieldId}-labels`}
                      placeholder={gt`Comma-separated`}
                      value={labels}
                      onChange={(event) => setLabels(event.target.value)}
                    />
                  </div>
                ) : null}
                {canPrioritize ? (
                  <div className="w-40 space-y-1.5">
                    <Label id={`${fieldId}-priority`}>
                      <T context="work item priority field">Priority</T>
                    </Label>
                    <Select
                      items={PRIORITY_CHOICES.map((value) => ({
                        value,
                        label: messages(PRIORITY_LABELS[value]),
                      }))}
                      value={priority}
                      onValueChange={(value) => {
                        const next = PRIORITY_CHOICES.find((choice) => choice === value);
                        if (next !== undefined) setPriority(next);
                      }}
                    >
                      <SelectTrigger aria-labelledby={`${fieldId}-priority`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectPopup>
                        {PRIORITY_CHOICES.map((value) => (
                          <SelectItem key={value} value={value}>
                            {messages(PRIORITY_LABELS[value])}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  </div>
                ) : null}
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

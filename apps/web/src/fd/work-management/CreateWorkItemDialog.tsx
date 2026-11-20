import type { EnvironmentId } from "@t3tools/contracts";
import type { WorkItemSummary, WorkSource } from "@t3tools/contracts/fd/work-management";
import { T, useGT, Var } from "gt-react";
import { useState } from "react";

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
import { Textarea } from "../../components/ui/textarea";
import { randomUUID } from "../../lib/utils";
import { useAtomCommand } from "../../state/use-atom-command";
import { workCommandError } from "./shared";
import { workCommands } from "./state";

/** Creates an item in one source; cancel the item later instead of deleting it. */
export function CreateWorkItemDialog({
  environmentId,
  source,
  onOpenChange,
  onCreated,
}: {
  environmentId: EnvironmentId;
  source: WorkSource | null;
  onOpenChange: (open: boolean) => void;
  onCreated: (item: WorkItemSummary) => void;
}) {
  const gt = useGT();
  const create = useAtomCommand(workCommands.createItem);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [labels, setLabels] = useState("");
  const [requestId, setRequestId] = useState(() => randomUUID());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [formSource, setFormSource] = useState(source);
  if (source !== formSource) {
    setFormSource(source);
    if (source !== null) {
      setTitle("");
      setBody("");
      setLabels("");
      setError(null);
      setRequestId(randomUUID());
    }
  }

  const submit = async () => {
    if (source === null || title.trim().length === 0) return;
    setPending(true);
    const parsedLabels = labels
      .split(",")
      .map((label) => label.trim())
      .filter((label) => label.length > 0);
    const result = await create({
      environmentId,
      input: {
        sourceId: source.sourceId,
        title: title.trim(),
        ...(body.trim().length === 0 ? {} : { body }),
        ...(parsedLabels.length === 0 ? {} : { labels: parsedLabels }),
        // Reused on retry so a lost response cannot create the item twice.
        clientRequestId: requestId,
      },
    });
    setPending(false);
    if (result._tag === "Success") {
      onOpenChange(false);
      onCreated(result.value);
    } else setError(workCommandError(result));
  };

  return (
    <Dialog
      open={source !== null}
      onOpenChange={(next) => (pending ? undefined : onOpenChange(next))}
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
          <div className="space-y-2">
            <Input
              aria-label={gt("Title", { $context: "work item title field" })}
              placeholder={gt("Title", { $context: "work item title field" })}
              value={title}
              autoFocus
              onChange={(event) => setTitle(event.target.value)}
            />
            <Textarea
              aria-label={gt("Description", { $context: "work item description field" })}
              placeholder={gt("Description (Markdown)")}
              value={body}
              onChange={(event) => setBody(event.target.value)}
            />
            {source?.capabilities.fields.includes("labels") ? (
              <Input
                aria-label={gt("Labels", { $context: "work item labels field" })}
                placeholder={gt("Labels, comma-separated")}
                value={labels}
                onChange={(event) => setLabels(event.target.value)}
              />
            ) : null}
            {error ? <p className="text-destructive text-xs">{error}</p> : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() => onOpenChange(false)}
          >
            <T>Cancel</T>
          </Button>
          <Button
            size="sm"
            disabled={pending || title.trim().length === 0}
            onClick={() => void submit()}
          >
            {pending
              ? gt("Creating...")
              : gt("Create", { $context: "button that creates a work item" })}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

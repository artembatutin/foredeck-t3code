import type {
  WorkItemCreateInput,
  WorkPriority,
  WorkSourceId,
} from "@t3tools/contracts/fd/work-management";

/** The New item dialog's fields as typed; `"none"` is the No priority choice. */
export interface CreateWorkItemFields {
  readonly sourceId: WorkSourceId;
  readonly title: string;
  readonly body: string;
  readonly labels: string;
  readonly priority: WorkPriority | "none";
  readonly clientRequestId: string;
}

export function createWorkItemInput(fields: CreateWorkItemFields): WorkItemCreateInput {
  const labels = fields.labels
    .split(",")
    .map((label) => label.trim())
    .filter((label) => label.length > 0);
  return {
    sourceId: fields.sourceId,
    title: fields.title.trim(),
    ...(fields.body.trim().length === 0 ? {} : { body: fields.body }),
    ...(fields.priority === "none" ? {} : { priority: fields.priority }),
    ...(labels.length === 0 ? {} : { labels }),
    // Reused on retry so a lost response cannot create the item twice.
    clientRequestId: fields.clientRequestId,
  };
}

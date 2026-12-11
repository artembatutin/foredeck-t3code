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
  /** Labels another feature's finish adds, such as Factory's queue label. */
  readonly addedLabels?: ReadonlyArray<string>;
  readonly priority: WorkPriority | "none";
  /** The source's issue type by name; empty for the source's default. */
  readonly type?: string;
  readonly clientRequestId: string;
}

export function createWorkItemInput(fields: CreateWorkItemFields): WorkItemCreateInput {
  const typed = fields.labels
    .split(",")
    .map((label) => label.trim())
    .filter((label) => label.length > 0);
  const labels = [...new Set([...typed, ...(fields.addedLabels ?? [])])];
  return {
    sourceId: fields.sourceId,
    title: fields.title.trim(),
    ...(fields.body.trim().length === 0 ? {} : { body: fields.body }),
    ...(fields.priority === "none" ? {} : { priority: fields.priority }),
    ...(labels.length === 0 ? {} : { labels }),
    ...(fields.type === undefined || fields.type === "" ? {} : { type: fields.type }),
    // Reused on retry so a lost response cannot create the item twice.
    clientRequestId: fields.clientRequestId,
  };
}

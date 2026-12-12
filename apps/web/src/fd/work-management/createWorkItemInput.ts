import type {
  WorkItemCreateInput,
  WorkPriority,
  WorkSourceId,
} from "@t3tools/contracts/fd/work-management";

/** Who a new item is assigned to; `default` leaves it to the source. */
export type CreateWorkItemAssignee =
  | { readonly kind: "default" }
  | { readonly kind: "me" }
  | { readonly kind: "unassigned" }
  | { readonly kind: "person"; readonly id: string; readonly label: string };

/** The New item dialog's fields as typed; `"none"` is the No priority choice. */
export interface CreateWorkItemFields {
  readonly sourceId: WorkSourceId;
  readonly title: string;
  readonly body: string;
  readonly labels: string;
  /** Labels another feature's finish adds, such as Factory's queue label. */
  readonly addedLabels?: ReadonlyArray<string>;
  readonly priority: WorkPriority | "none";
  /** A priority of the source's own scheme by its id, written in place of `priority`. */
  readonly nativePriority?: string | undefined;
  /** The source's issue type by name; empty for the source's default. */
  readonly type?: string;
  readonly assignee?: CreateWorkItemAssignee;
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
    ...(fields.nativePriority !== undefined
      ? { nativePriority: fields.nativePriority }
      : fields.priority === "none"
        ? {}
        : { priority: fields.priority }),
    ...(labels.length === 0 ? {} : { labels }),
    ...(fields.type === undefined || fields.type === "" ? {} : { type: fields.type }),
    ...assigneeInput(fields.assignee),
    // Reused on retry so a lost response cannot create the item twice.
    clientRequestId: fields.clientRequestId,
  };
}

const assigneeInput = (
  assignee: CreateWorkItemAssignee | undefined,
): Pick<WorkItemCreateInput, "assignee" | "assignToMe"> => {
  switch (assignee?.kind) {
    case "me":
      return { assignToMe: true };
    case "unassigned":
      return { assignee: null };
    case "person":
      return { assignee: assignee.id };
    default:
      return {};
  }
};

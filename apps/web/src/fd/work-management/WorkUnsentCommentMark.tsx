import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WorkItemRef } from "@t3tools/contracts/fd/work-management";
import { useGT } from "gt-react";
import { PencilIcon } from "lucide-react";

import { useWorkHasCommentDraft } from "./commentDraft";

/** The pencil a list row and a board card show while the item holds an unsent comment. */
export function WorkUnsentCommentMark({
  environmentId,
  itemRef,
}: {
  environmentId: EnvironmentId;
  itemRef: WorkItemRef;
}) {
  const gt = useGT();
  const held = useWorkHasCommentDraft(environmentId, itemRef);
  if (!held) return null;
  const label = gt`Unsent comment`;
  return (
    <PencilIcon role="img" aria-label={label} className="size-3 shrink-0 text-muted-foreground">
      <title>{label}</title>
    </PencilIcon>
  );
}

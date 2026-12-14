import { WORK_LIST_GROUPS, type WorkListGroup } from "@t3tools/client-runtime/fd/work-management";
import { useMessages } from "gt-react";
import type { ReactNode } from "react";

import { FdListRowGrid, FdListSection } from "../list-rows";

/** A group of the All and Active lists: a folding header naming whose move it is, then its rows. */
export function WorkListGroupSection({
  group,
  count,
  more,
  open,
  onToggle,
  footer,
  children,
}: {
  group: WorkListGroup;
  /** Null until the group's read has come back. */
  count: number | null;
  /** More pages exist, so the count is of the items loaded so far. */
  more: boolean;
  open: boolean;
  onToggle: () => void;
  /** Shown under the rows while the group is open. */
  footer: ReactNode;
  children: ReactNode;
}) {
  const messages = useMessages();
  const label = messages(WORK_LIST_GROUPS.find((entry) => entry.value === group)!.label);
  return (
    <FdListSection
      label={label}
      count={count}
      more={more}
      fold={{ open, onOpenChange: () => onToggle() }}
    >
      <FdListRowGrid role="presentation">{children}</FdListRowGrid>
      {footer}
    </FdListSection>
  );
}

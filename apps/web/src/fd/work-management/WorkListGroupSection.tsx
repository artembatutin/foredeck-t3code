import { WORK_LIST_GROUPS, type WorkListGroup } from "@t3tools/client-runtime/fd/work-management";
import { useGT, useMessages } from "gt-react";
import type { ReactNode } from "react";

import { FdListRowGrid, FdListSection } from "../list-rows";
import { FdListGhost } from "../states";

/** A group of the All and Active lists: a folding header naming whose move it is, then its rows. */
export function WorkListGroupSection({
  group,
  count,
  more,
  total = null,
  open,
  onToggle,
  footer,
  children,
}: {
  group: WorkListGroup;
  /** Null until the group's read has come back; open meanwhile, it shows loading rows. */
  count: number | null;
  /** More pages exist, so the count is of the items loaded so far. */
  more: boolean;
  /** With `more`, every item the group's read matches, where its sources count them. */
  total?: number | null;
  open: boolean;
  onToggle: () => void;
  /** Shown under the rows while the group is open. */
  footer: ReactNode;
  children: ReactNode;
}) {
  const gt = useGT();
  const messages = useMessages();
  const label = messages(WORK_LIST_GROUPS.find((entry) => entry.value === group)!.label);
  return (
    <FdListSection
      label={label}
      count={count}
      more={more}
      of={
        total === null || count === null || total <= count
          ? undefined
          : gt({
              context: "a group's whole count after its loaded count, as in 100 of 411",
            })`of ${{ total }}`
      }
      fold={{ open, onOpenChange: () => onToggle() }}
    >
      <FdListRowGrid role="presentation">{children}</FdListRowGrid>
      {count === null ? <FdListGhost label={gt`Loading work items…`} /> : null}
      {footer}
    </FdListSection>
  );
}

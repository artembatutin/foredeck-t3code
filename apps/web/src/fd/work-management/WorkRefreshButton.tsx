import { workListsWaiting, type WorkSourcePages } from "@t3tools/client-runtime/fd/work-management";
import { useGT } from "gt-react";

import { FdPageRefreshButton } from "../page-header";

/** Busy while any list read is out, rows already drawn or not, so a cached list says it is old. */
export function WorkRefreshButton({
  lists,
  title,
  disabled,
  onClick,
}: {
  readonly lists: ReadonlyArray<{ readonly pages: WorkSourcePages }>;
  readonly title: string | undefined;
  readonly disabled: boolean;
  readonly onClick: () => void;
}) {
  const gt = useGT();
  const refreshing = workListsWaiting(lists);
  return (
    <FdPageRefreshButton
      label={refreshing ? gt`Refreshing` : gt`Refresh work`}
      refreshing={refreshing}
      title={title}
      disabled={disabled}
      onClick={onClick}
    />
  );
}

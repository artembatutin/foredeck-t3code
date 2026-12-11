import { useGT } from "gt-react";

import { Button } from "../../components/ui/button";
import { RefreshIcon } from "../../components/ui/refresh-icon";

/** Busy while any list read is out, rows already drawn or not, so a cached list says it is old. */
export function WorkRefreshButton({
  refreshing,
  title,
  disabled,
  onClick,
}: {
  readonly refreshing: boolean;
  readonly title: string | undefined;
  readonly disabled: boolean;
  readonly onClick: () => void;
}) {
  const gt = useGT();
  return (
    <Button
      size="icon-sm"
      variant="ghost"
      aria-label={refreshing ? gt`Refreshing` : gt`Refresh work`}
      aria-busy={refreshing || undefined}
      title={title}
      disabled={disabled}
      onClick={onClick}
    >
      <RefreshIcon size="md" refreshing={refreshing} />
    </Button>
  );
}

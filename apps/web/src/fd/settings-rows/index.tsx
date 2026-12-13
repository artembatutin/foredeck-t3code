import { type ReactNode, useId } from "react";

import { Switch } from "../../components/ui/switch";
import { cn } from "../../lib/utils";

/**
 * A switch row of the fd settings, laid out like the settings page's own rows: the label and its
 * help at the left, the switch at the right end with no On or Off words, named by the label.
 */
export function FdSwitchRow({
  label,
  help,
  checked,
  disabled,
  onCheckedChange,
  className,
}: {
  label: ReactNode;
  help?: ReactNode;
  checked: boolean;
  disabled?: boolean;
  onCheckedChange: (checked: boolean) => void;
  className?: string;
}) {
  const labelId = useId();
  const helpId = useId();
  return (
    <div className={cn("flex items-center justify-between gap-3", className)}>
      <div className="min-w-0 space-y-0.5">
        <p id={labelId} className="text-sm">
          {label}
        </p>
        {help ? (
          <p id={helpId} className="text-muted-foreground text-xs">
            {help}
          </p>
        ) : null}
      </div>
      <Switch
        aria-labelledby={labelId}
        aria-describedby={help ? helpId : undefined}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(next) => onCheckedChange(Boolean(next))}
      />
    </div>
  );
}

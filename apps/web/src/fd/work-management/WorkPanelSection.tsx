import type { ComponentProps, ReactNode } from "react";

import { cn } from "../../lib/utils";

/**
 * One section of the Work item panel: the heading on the left, an optional status after it and
 * the section's actions on the right, which wrap below the heading when the panel is too narrow.
 */
export function WorkPanelSection({
  title,
  label,
  status,
  actions,
  className,
  children,
  ...props
}: Omit<ComponentProps<"section">, "title" | "aria-label"> & {
  readonly title: ReactNode;
  /** The section's accessible name. */
  readonly label: string;
  readonly status?: ReactNode;
  readonly actions?: ReactNode;
}) {
  return (
    <section className={cn("space-y-2", className)} aria-label={label} {...props}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h3 className="shrink-0 font-medium text-sm">{title}</h3>
        {status === undefined ? null : (
          <div className="flex min-w-0 items-center gap-2">{status}</div>
        )}
        {actions === undefined ? null : (
          <div className="ms-auto flex shrink-0 items-center gap-2">{actions}</div>
        )}
      </div>
      {children}
    </section>
  );
}

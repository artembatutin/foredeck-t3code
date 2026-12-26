import { part, plural, useGT } from "gt-react";
import { ChevronDownIcon, FolderIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../../components/ui/button";
import {
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuTrigger,
} from "../../components/ui/menu";
import { cn } from "../../lib/utils";

export interface FdProjectChoice {
  readonly key: string;
  readonly title: string;
  /** How many of its rows need the viewer, or what reads that once the menu opens. */
  readonly needsYou?: ReactNode;
  /** Why it cannot be chosen. */
  readonly unavailable?: string | undefined;
}

const ALL = "all";

/**
 * Where a list page looks, first in its toolbar: one project or all of them, each with what needs
 * the viewer there. Nothing to choose with a single project, so nothing is drawn.
 */
export function FdProjectMenu({
  projects,
  chosen,
  onChoose,
  className,
}: {
  projects: ReadonlyArray<FdProjectChoice>;
  /** The chosen project's key; null for all. */
  chosen: string | null;
  onChoose: (key: string | null) => void;
  className?: string | undefined;
}) {
  const gt = useGT();
  if (projects.length < 2) return null;
  const current = projects.find(({ key }) => key === chosen)?.title ?? gt`All projects`;
  return (
    <Menu>
      <MenuTrigger
        data-fd-project-menu=""
        aria-label={gt({ context: "which project a list page shows" })`Project: ${{
          project: current,
        }}`}
        render={<Button size="sm" variant="outline" />}
        className={cn("max-w-48 min-w-0 shrink-0", className)}
      >
        <FolderIcon aria-hidden />
        <span className="min-w-0 truncate">{current}</span>
        <ChevronDownIcon aria-hidden />
      </MenuTrigger>
      <MenuPopup align="start">
        <MenuRadioGroup
          value={chosen ?? ALL}
          onValueChange={(next) => onChoose(next === ALL ? null : (next as string))}
        >
          <MenuRadioItem value={ALL}>
            <span className="flex min-w-0 items-center gap-2">
              <span className="min-w-0 flex-1 truncate">{gt`All projects`}</span>
              <MenuRadioItemIndicator />
            </span>
          </MenuRadioItem>
          <MenuSeparator />
          {projects.map((project) => (
            <MenuRadioItem
              key={project.key}
              value={project.key}
              disabled={project.unavailable !== undefined}
            >
              <span className="flex min-w-0 items-center gap-2">
                {project.unavailable === undefined ? (
                  <>
                    <span className="max-w-64 min-w-0 flex-1 truncate">{project.title}</span>
                    {project.needsYou}
                  </>
                ) : (
                  <span className="flex max-w-64 min-w-0 flex-1 flex-col">
                    <span className="truncate">{project.title}</span>
                    <span className="whitespace-normal break-words text-muted-foreground text-xs">
                      {project.unavailable}
                    </span>
                  </span>
                )}
                <MenuRadioItemIndicator />
              </span>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

/** A project's "3 need you" in the project menu; nothing at none. */
export function FdNeedsYouCount({ count, more = false }: { count: number; more?: boolean }) {
  const gt = useGT();
  if (count === 0) return null;
  return (
    <span className="shrink-0 text-warning-foreground text-xs tabular-nums">
      {more
        ? gt({ context: "at least this many rows of a project" })`${{ count }}+ need you`
        : gt`${plural(
            { count },
            { one: part`${{ count }} needs you`, other: part`${{ count }} need you` },
          )}`}
    </span>
  );
}

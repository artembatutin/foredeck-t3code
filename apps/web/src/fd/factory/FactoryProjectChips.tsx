import { T, useGT, plural, part } from "gt-react";

import { Toggle, ToggleGroup } from "../../components/ui/toggle-group";
import { FACTORY_ALL_PROJECTS, type FactoryProjectChip } from "./projectFilter";

/**
 * All and one chip per project, each with its deliveries not finished, a number left out at none.
 * A project's is in the warning tone, after the sidebar's Factory mark, when any waits on the
 * owner. Not drawn for a single project.
 */
export function FactoryProjectChips({
  chips,
  chosen,
  onChoose,
}: {
  chips: ReadonlyArray<FactoryProjectChip>;
  /** The chosen project's key; null for all. */
  chosen: string | null;
  onChoose: (project: string) => void;
}) {
  const gt = useGT();
  if (chips.length < 2) return null;
  const total = chips.reduce((sum, chip) => sum + chip.active, 0);
  return (
    <div className="px-3">
      <ToggleGroup
        aria-label={gt({ context: "filter of the Factory page" })`Projects`}
        className="flex-wrap"
        value={[chosen ?? FACTORY_ALL_PROJECTS]}
        onValueChange={(next) => {
          // Pressing the chosen chip again would leave none chosen.
          if (next[0] !== undefined) onChoose(next[0] as string);
        }}
      >
        <Toggle
          value={FACTORY_ALL_PROJECTS}
          aria-label={gt({
            context: "Factory filter chip for every project",
          })`All, ${plural({ count: total }, { one: part`${{ count: total }} delivery`, other: part`${{ count: total }} deliveries` })}`}
        >
          <T context="every project">All</T>
          {total === 0 ? null : <span className="text-muted-foreground tabular-nums">{total}</span>}
        </Toggle>
        {chips.map((chip) => (
          <Toggle
            key={chip.key}
            value={chip.key}
            aria-label={
              chip.needsYou > 0
                ? gt({
                    context: "Factory filter chip for one project, with how many need the user",
                  })`${{ title: chip.title }}, ${plural({ count: chip.active }, { one: part`${{ count: chip.active }} delivery`, other: part`${{ count: chip.active }} deliveries` })}, ${plural({ waiting: chip.needsYou }, { one: part`${{ waiting: chip.needsYou }} needs you`, other: part`${{ waiting: chip.needsYou }} need you` })}`
                : gt({
                    context: "Factory filter chip for one project",
                  })`${{ title: chip.title }}, ${plural({ count: chip.active }, { one: part`${{ count: chip.active }} delivery`, other: part`${{ count: chip.active }} deliveries` })}`
            }
          >
            <span className="max-w-48 truncate">{chip.title}</span>
            {chip.needsYou > 0 ? (
              <span className="flex items-center gap-1 text-warning-foreground tabular-nums">
                <span aria-hidden className="size-1.5 rounded-full bg-warning-foreground" />
                {chip.active}
              </span>
            ) : chip.active === 0 ? null : (
              <span className="text-muted-foreground tabular-nums">{chip.active}</span>
            )}
          </Toggle>
        ))}
      </ToggleGroup>
    </div>
  );
}

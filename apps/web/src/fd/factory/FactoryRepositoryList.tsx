import type { FactoryRepositoryRow } from "@t3tools/client-runtime/fd/factory";
import { part, plural, useGT } from "gt-react";
import { ChevronDownIcon } from "lucide-react";

import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { FdExternalLinkIcon } from "../list-rows";

const nameOf = (row: FactoryRepositoryRow) => row.name ?? row.key;

function useStateWord() {
  const gt = useGT();
  return (state: FactoryRepositoryRow["state"]) => {
    switch (state) {
      case "open":
        return gt({ context: "a pull request's state" })`open`;
      case "merged":
        return gt({ context: "a pull request's state" })`merged`;
      case "closed":
        return gt({ context: "a pull request's state" })`closed without merging`;
      case "not_opened":
        return gt({ context: "a pull request's state" })`not opened yet`;
      case "unknown":
        return gt({ context: "a pull request's state" })`unknown`;
    }
  };
}

/**
 * A delivery's repositories one to a line, in the order they merge: each one's name, pull request
 * and where it stands. Nothing for a delivery of one repository, whose card names its pull request.
 */
export function FactoryRepositoryList({ rows }: { rows: ReadonlyArray<FactoryRepositoryRow> }) {
  const gt = useGT();
  const stateWord = useStateWord();
  if (rows.length < 2) return null;
  return (
    <ol aria-label={gt`Pull requests by repository`} className="space-y-1 text-xs">
      {rows.map((row) => (
        <li key={row.key} className="flex min-w-0 items-center gap-2">
          <span className="truncate font-medium">{nameOf(row)}</span>
          {row.pullRequest === null ? null : row.pullRequest.url === null ? (
            <span className="shrink-0 tabular-nums">#{row.pullRequest.number}</span>
          ) : (
            <a
              href={row.pullRequest.url}
              target="_blank"
              rel="noreferrer"
              className="shrink-0 tabular-nums underline-offset-2 hover:underline"
            >
              #{row.pullRequest.number}
            </a>
          )}
          <span className="shrink-0 text-muted-foreground">{stateWord(row.state)}</span>
        </li>
      ))}
    </ol>
  );
}

/** A delivery's pull requests across several repositories, behind one link-sized menu. */
export function FactoryPullRequestsMenu({ rows }: { rows: ReadonlyArray<FactoryRepositoryRow> }) {
  const gt = useGT();
  const stateWord = useStateWord();
  const count = rows.filter((row) => row.pullRequest !== null).length;
  return (
    <Menu>
      <MenuTrigger
        render={
          <button
            type="button"
            aria-label={gt`Pull requests of this delivery`}
            className="pointer-events-auto relative z-10 inline-flex shrink-0 items-center gap-0.5 tabular-nums underline-offset-2 hover:text-foreground hover:underline"
          />
        }
      >
        {gt`${plural({ count }, { one: part`${{ count }} PR`, other: part`${{ count }} PRs` })}`}
        <ChevronDownIcon aria-hidden className="size-3" />
      </MenuTrigger>
      <MenuPopup align="start">
        {rows.map((row) =>
          row.pullRequest === null || row.pullRequest.url === null ? (
            <MenuItem key={row.key} disabled>
              {nameOf(row)}
              {row.pullRequest === null ? null : ` #${row.pullRequest.number}`} ·{" "}
              {stateWord(row.state)}
            </MenuItem>
          ) : (
            <MenuItem
              key={row.key}
              render={<a href={row.pullRequest.url} target="_blank" rel="noreferrer" />}
            >
              {nameOf(row)} #{row.pullRequest.number} · {stateWord(row.state)}
              <FdExternalLinkIcon />
            </MenuItem>
          ),
        )}
      </MenuPopup>
    </Menu>
  );
}

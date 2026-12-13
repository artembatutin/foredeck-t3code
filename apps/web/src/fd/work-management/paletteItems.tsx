import { useAtomValue } from "@effect/atom-react";
import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { workItemStatus } from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { type WorkItemSummary, workItemRefString } from "@t3tools/contracts/fd/work-management";
import { useNavigate } from "@tanstack/react-router";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { msg } from "gt-react";
import { useEffect, useState } from "react";

import type { CommandPaletteGroup } from "../../components/CommandPalette.logic";
import { ITEM_ICON_CLASS } from "../../components/CommandPalette.logic";
import { m, type MessageResolver } from "../../i18n/messages";
import { WorkStatusMark } from "./shared";
import { workEnvironment } from "./state";
import { WORK_SEARCH_DEBOUNCE_MS } from "./useWorkSearchInput";
import { useWorkProjects } from "./workProjects";

/** The palette searches Work once this many characters are typed. */
const WORK_PALETTE_MIN_QUERY = 2;
const WORK_PALETTE_ITEM_LIMIT = 8;

interface PaletteProject {
  readonly environmentId: EnvironmentId;
  readonly id: ProjectId;
  readonly title: string;
}

interface PaletteMatch {
  readonly project: PaletteProject;
  readonly item: WorkItemSummary;
}

const NO_MATCHES = Atom.make<ReadonlyArray<PaletteMatch>>([]);

// Each project's sources, then the first page of the same search Work's toolbar reads. A source
// that fails or has not answered adds nothing, so the palette never shows a Work error.
const matchesFamily = Atom.family((key: string) => {
  const { projects, term } = JSON.parse(key) as {
    readonly projects: ReadonlyArray<PaletteProject>;
    readonly term: string;
  };
  return Atom.readable((get): ReadonlyArray<PaletteMatch> => {
    const matches: Array<PaletteMatch> = [];
    for (const project of projects) {
      const listed = Option.getOrUndefined(
        AsyncResult.value(
          get(
            workEnvironment.sources({
              environmentId: project.environmentId,
              input: { projectId: project.id, includeDisconnected: false },
            }),
          ),
        ),
      );
      if (listed === undefined || listed.sources.length === 0) continue;
      const lists = get(
        workEnvironment.pagedList({
          environmentId: project.environmentId,
          sources: listed.sources.map(({ sourceId, kind }) => ({ sourceId, kind })),
          search: term,
          pageCount: 1,
        }),
      );
      for (const { pages } of lists) {
        if (pages.failed) continue;
        for (const item of pages.items) matches.push({ project, item });
      }
    }
    const folded = term.toLowerCase();
    // An item named by its key leads; the rest keep the order their sources listed them in.
    return [
      ...matches.filter(({ item }) => item.key.toLowerCase() === folded),
      ...matches.filter(({ item }) => item.key.toLowerCase() !== folded),
    ].slice(0, WORK_PALETTE_ITEM_LIMIT);
  }).pipe(Atom.withLabel("work:palette-matches"));
});

/** The palette's Work items group for what was typed, or null while there is nothing to list. */
function workPaletteItemGroup(input: {
  readonly matches: ReadonlyArray<PaletteMatch>;
  readonly open: (project: PaletteProject, item: WorkItemSummary) => Promise<void>;
  readonly resolve?: MessageResolver | undefined;
}): CommandPaletteGroup | null {
  if (input.matches.length === 0) return null;
  const resolve = input.resolve ?? m;
  return {
    value: "work-items",
    label: resolve(msg("Work items")),
    items: input.matches.map(({ project, item }) => ({
      kind: "action",
      value: `work-item:${project.environmentId}:${workItemRefString(item.ref)}`,
      searchTerms: [item.key, item.title],
      title: item.title,
      searchTitle: item.title,
      titleLeadingContent: (
        <span className="shrink-0 text-muted-foreground text-xs tabular-nums">{item.key}</span>
      ),
      description: project.title,
      icon: <WorkStatusMark status={workItemStatus(item)} className={ITEM_ICON_CLASS} />,
      run: () => input.open(project, item),
    })),
  };
}

/**
 * Work items whose key or title matches the palette's text, read once typing pauses. Unmounting
 * with the palette clears the pending search and drops the read. Without Work there are no
 * projects to search, so nothing is read.
 */
export function useWorkPaletteItems(
  query: string,
  enabled: boolean,
  resolve?: MessageResolver,
): CommandPaletteGroup | null {
  const navigate = useNavigate();
  const projects = useWorkProjects();
  const typed = enabled ? query.trim() : "";
  const [term, setTerm] = useState("");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- debounce timer so typing reads Work once it pauses
  useEffect(() => {
    if (typed.length < WORK_PALETTE_MIN_QUERY) return;
    const timer = setTimeout(() => setTerm(typed), WORK_SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [typed]);
  const searched = typed.length >= WORK_PALETTE_MIN_QUERY && term === typed;
  const matches = useAtomValue(
    searched && projects.length > 0
      ? matchesFamily(
          JSON.stringify({
            projects: projects.map(({ environmentId, id, title }) => ({
              environmentId,
              id,
              title,
            })),
            term,
          }),
        )
      : NO_MATCHES,
  );
  return workPaletteItemGroup({
    matches: searched ? matches : [],
    resolve,
    open: async (project, item) => {
      await navigate({
        to: "/work",
        search: {
          project: scopedProjectKey(scopeProjectRef(project.environmentId, project.id)),
          item: workItemRefString(item.ref),
        },
      });
    },
  });
}

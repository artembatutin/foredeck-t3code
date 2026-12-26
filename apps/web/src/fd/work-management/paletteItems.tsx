import { useAtomValue } from "@effect/atom-react";
import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  WORK_STATUS_LABELS,
  workItemStatus,
  workWorkflowQuery,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  type WorkItemSummary,
  type WorkWorkflowStatus,
  workItemRefString,
} from "@t3tools/contracts/fd/work-management";
import { useNavigate } from "@tanstack/react-router";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg, mSource } from "gt-react";
import { SearchIcon } from "lucide-react";
import { useEffect, useState } from "react";

import type { CommandPaletteGroup } from "../../components/CommandPalette.logic";
import { ITEM_ICON_CLASS } from "../../components/CommandPalette.logic";
import { type MessageResolver } from "../../i18n/messages";
import { WorkStatusMark } from "./shared";
import { workEnvironment, workSupportAtom } from "./state";
import { WORK_SEARCH_DEBOUNCE_MS } from "./useWorkSearchInput";
import { useWorkProjects } from "./workProjects";

/** The palette searches Work once this many characters are typed. */
const WORK_PALETTE_MIN_QUERY = 2;
const WORK_PALETTE_ITEM_LIMIT = 8;
/** Typed text that could be an item key, such as `fd-st0019`, `PROJ-12` or `#123`. */
const ITEM_KEY_SHAPE = /^(?:[a-z][a-z0-9]*-[a-z0-9]+|#\d+)$/i;

interface PaletteProject {
  readonly environmentId: EnvironmentId;
  readonly id: ProjectId;
  readonly title: string;
}

interface PaletteMatch {
  readonly project: PaletteProject;
  readonly item: WorkItemSummary;
  /** The item's source's own statuses, which choose its status mark as its list row's. */
  readonly workflow: ReadonlyArray<WorkWorkflowStatus> | null;
}

interface PaletteSearch {
  readonly matches: ReadonlyArray<PaletteMatch>;
  /** A source has not answered yet, so more matches may still arrive. */
  readonly pending: boolean;
}

const NO_MATCHES = Atom.make<PaletteSearch>({ matches: [], pending: false });

// Each project's sources, then the first page of the same search Work's toolbar reads. A source
// that fails or has not answered adds nothing, so the palette never shows a Work error.
const matchesFamily = Atom.family((key: string) => {
  const { projects, term } = JSON.parse(key) as {
    readonly projects: ReadonlyArray<PaletteProject>;
    readonly term: string;
  };
  return Atom.readable((get): PaletteSearch => {
    const matches: Array<PaletteMatch> = [];
    let pending = false;
    for (const project of projects) {
      const read = get(
        workEnvironment.sources({
          environmentId: project.environmentId,
          input: { projectId: project.id, includeDisconnected: false },
        }),
      );
      const listed = Option.getOrUndefined(AsyncResult.value(read));
      if (listed === undefined && read._tag !== "Failure") pending = true;
      if (listed === undefined || listed.sources.length === 0) continue;
      const lists = get(
        workEnvironment.pagedList({
          environmentId: project.environmentId,
          sources: listed.sources.map(({ sourceId, kind }) => ({ sourceId, kind })),
          search: term,
          pageCount: 1,
        }),
      );
      const found = lists.flatMap(({ pages }) => {
        if (pages.waiting) pending = true;
        return pages.failed ? [] : pages.items;
      });
      if (found.length === 0) continue;
      // Read only once the project has a match; a source not read yet marks as it would unread.
      const sourceIds = listed.sources.map(({ sourceId }) => sourceId);
      const workflows = get(
        workEnvironment.workflows({
          environmentId: project.environmentId,
          sourceIds,
          supported:
            workWorkflowQuery(get(workSupportAtom).get(project.environmentId), sourceIds[0]!) !==
            undefined,
        }),
      );
      for (const item of found) {
        matches.push({
          project,
          item,
          workflow: workflows.statuses.get(item.ref.sourceId) ?? null,
        });
      }
    }
    const folded = term.toLowerCase();
    // An item named by its key leads; the rest keep the order their sources listed them in.
    return {
      matches: [
        ...matches.filter(({ item }) => item.key.toLowerCase() === folded),
        ...matches.filter(({ item }) => item.key.toLowerCase() !== folded),
      ].slice(0, WORK_PALETTE_ITEM_LIMIT),
      pending,
    };
  }).pipe(Atom.withLabel("work:palette-matches"));
});

const KEY_GROUP = "work-items-key";

function ItemKey({ children }: { readonly children: string }) {
  return <span className="shrink-0 text-muted-foreground text-xs tabular-nums">{children}</span>;
}

/** A Work items group for what was typed, or null while there is nothing to list. */
function workPaletteItemGroup(input: {
  readonly value: string;
  readonly label: string;
  readonly matches: ReadonlyArray<PaletteMatch>;
  readonly open: (project: PaletteProject, item: WorkItemSummary) => Promise<void>;
}): CommandPaletteGroup | null {
  if (input.matches.length === 0) return null;
  return {
    value: input.value,
    label: input.label,
    items: input.matches.map(({ project, item, workflow }) => ({
      kind: "action",
      value: `work-item:${project.environmentId}:${workItemRefString(item.ref)}`,
      searchTerms: [item.key, item.title],
      title: item.title,
      searchTitle: item.title,
      titleLeadingContent: <ItemKey>{item.key}</ItemKey>,
      description: project.title,
      icon: (
        <WorkStatusMark
          status={workItemStatus(item)}
          workflow={workflow}
          label={item.nativeStatus?.name ?? mSource(WORK_STATUS_LABELS[item.status])}
          className={ITEM_ICON_CLASS}
        />
      ),
      run: () => input.open(project, item),
    })),
  };
}

/**
 * The one row that holds the key-named item's place while Work looks the key up. Like that item's
 * row it has no heading and a key and description line, so the rows under it keep their places.
 */
function workPaletteLookingGroup(key: string, resolve: MessageResolver): CommandPaletteGroup {
  return {
    value: KEY_GROUP,
    label: "",
    items: [
      {
        kind: "action",
        value: `${KEY_GROUP}:looking`,
        searchTerms: [],
        title: resolve(msg("Looking in Work…")),
        titleLeadingContent: <ItemKey>{key}</ItemKey>,
        description: resolve(msg("Work items")),
        icon: <SearchIcon className={ITEM_ICON_CLASS} />,
        disabled: true,
        run: async () => {},
      },
    ],
  };
}

export interface WorkPaletteGroups {
  /** One row above every other group: the item the typed key names, or its placeholder. */
  readonly leading: CommandPaletteGroup | null;
  /** Shown after the palette's own groups: other matches. */
  readonly trailing: CommandPaletteGroup | null;
}

/**
 * Work items whose key or title matches the palette's text, read once typing pauses. An item
 * named by its exact key leads the palette, so Enter opens it. Unmounting with the palette clears
 * the pending search and drops the read. Without Work there are no projects to search, so
 * nothing is read.
 */
export function useWorkPaletteItems(
  query: string,
  enabled: boolean,
  resolve?: MessageResolver,
): WorkPaletteGroups {
  const navigate = useNavigate();
  const projects = useWorkProjects();
  const typed = enabled ? query.trim() : "";
  const searchable = typed.length >= WORK_PALETTE_MIN_QUERY && projects.length > 0;
  const [term, setTerm] = useState("");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- debounce timer so typing reads Work once it pauses
  useEffect(() => {
    if (!searchable) return;
    const timer = setTimeout(() => setTerm(typed), WORK_SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchable, typed]);
  const searched = searchable && term === typed;
  const search = useAtomValue(
    searched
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
  const matches = searched ? search.matches : [];
  const resolveMessage = resolve ?? mSource;
  const open = async (project: PaletteProject, item: WorkItemSummary) => {
    await navigate({
      to: "/work",
      search: {
        project: scopedProjectKey(scopeProjectRef(project.environmentId, project.id)),
        item: workItemRefString(item.ref),
      },
    });
  };
  // Only the first item named by the key leads, so it takes exactly the placeholder's one row.
  const named = matches[0]?.item.key.toLowerCase() === typed.toLowerCase() ? matches[0] : null;
  const leading = named
    ? workPaletteItemGroup({ value: KEY_GROUP, label: "", matches: [named], open })
    : searchable && ITEM_KEY_SHAPE.test(typed) && (!searched || search.pending)
      ? workPaletteLookingGroup(typed, resolveMessage)
      : null;
  const trailing = workPaletteItemGroup({
    value: "work-items",
    label: resolveMessage(msg("Work items")),
    matches: named ? matches.slice(1) : matches,
    open,
  });
  return { leading, trailing };
}

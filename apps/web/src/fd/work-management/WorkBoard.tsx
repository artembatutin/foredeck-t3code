import {
  DndContext,
  type DragEndEvent,
  type DragOverEvent,
  DragOverlay,
  type DragStartEvent,
  KeyboardSensor,
  type CollisionDetection,
  type KeyboardCoordinateGetter,
  PointerSensor,
  pointerWithin,
  rectIntersection,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  runWorkBoardMove,
  runWorkUndo,
  workBoardAccepts,
  workBoardColumnOf,
  workBoardLayout,
  workBoardReachable,
  workBoardStatusColumn,
  workBoardUnreachable,
  type WorkBoardColumn,
  type WorkBoardMoveOutcome,
  type WorkBoardPendingMove,
  workColumnStatus,
  workItemKeyLabel,
  workItemStatus,
  workMoveWantsComment,
  type WorkStatusMark as WorkStatusMarkKind,
  workStatusMark,
  workStatusInput,
  workStatusUndo,
  type WorkUndo,
  workUndoMessage,
  type WorkRowMetaPart,
  workWriteOutcome,
  type WorkWriteOutcome,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type WorkItemSummary,
  type WorkPerson,
  type WorkPriorityOption,
  type WorkSource,
  type WorkSourceId,
  type WorkTransition,
  type WorkWorkflowStatus,
  workItemRefString,
} from "@t3tools/contracts/fd/work-management";
import { T, useGT, useMessages } from "gt-react";
import { ArrowRightLeftIcon, PlusIcon } from "lucide-react";
import { useKeptScroll } from "../kept-place";
import { FdDisclosureChevron } from "../list-rows";
import {
  type ComponentProps,
  type KeyboardEvent,
  type KeyboardEventHandler,
  type PointerEventHandler,
  type ReactNode,
  type RefObject,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";

import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { Menu, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { Textarea } from "../../components/ui/textarea";
import { cn, randomUUID } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import { useAtomCommand } from "../../state/use-atom-command";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import { SOURCE_KIND_LABELS, STATUS_LABELS, WorkStatusMark } from "./shared";
import { workCommands, workEnvironment } from "./state";
import { withStatusVersionCounts } from "./versionCounts";
import { useWorkToasts } from "./useWorkToasts";
import {
  WorkMoveMenuItems,
  type WorkMoveRows,
  type WorkMoveTargets,
  workMoveRows,
  workMoveTargets,
} from "./WorkMoveMenu";
import { WorkTransitionChoices, type WorkUndoing } from "./WorkTransitionChoices";
import { useWorkItemQuickEdit, type WorkQuickUpdate } from "./WorkQuickEdit";
import {
  WorkRowAssignee,
  WorkRowDetails,
  type WorkRowMetaEdit,
  WorkRowPlace,
  WorkRowPriority,
} from "./WorkRowMeta";
import { WorkUnsentCommentMark } from "./WorkUnsentCommentMark";

export interface WorkBoardEntry {
  readonly source: WorkSource;
  readonly item: WorkItemSummary;
}

const NO_COLUMNS: ReadonlySet<string> = new Set();
const NO_META: ReadonlyArray<WorkRowMetaPart> = [];
const NO_EDIT: WorkQuickUpdate = async () => ({ _tag: "failed", message: "" });

/** How many statuses a refused move offers to go to instead. */
const REACHABLE_OFFERED = 4;

/** The longest a toast waits for the board's scroll to a card to report its end. */
const REVEAL_SCROLL_LIMIT_MS = 10_000;

/** The one-time mark on a card the board brought into view. */
const REVEAL_KEYFRAMES = [
  { boxShadow: "0 0 0 2px var(--ring)" },
  { boxShadow: "0 0 0 2px transparent" },
];

/** How far to scroll so a span is whole within the shown one, its start first when it cannot fit. */
const workRevealDelta = (
  span: { readonly start: number; readonly end: number },
  shown: { readonly start: number; readonly end: number },
): number => {
  if (span.start < shown.start) return span.start - shown.start;
  if (span.end > shown.end) return Math.min(span.end - shown.end, span.start - shown.start);
  return 0;
};

/** Pointer drops land on the column under the pointer; keyboard drops on the column reached. */
const boardCollision: CollisionDetection = (args) => {
  const within = pointerWithin(args);
  return within.length > 0 ? within : rectIntersection(args);
};

/** Left and right move a card held from the keyboard to the next column that takes it. */
const columnCoordinates: KeyboardCoordinateGetter = (event, { context }) => {
  if (event.code !== "ArrowLeft" && event.code !== "ArrowRight") return undefined;
  event.preventDefault();
  const { collisionRect, droppableRects, droppableContainers, over } = context;
  if (collisionRect === null) return undefined;
  const from = (over === null ? undefined : droppableRects.get(over.id)) ?? collisionRect;
  const next = droppableContainers
    .getEnabled()
    .flatMap((container) => {
      const rect = droppableRects.get(container.id);
      return rect === undefined ? [] : [rect];
    })
    .filter((rect) => (event.code === "ArrowRight" ? rect.left > from.left : rect.left < from.left))
    .toSorted(
      (left, right) => Math.abs(left.left - from.left) - Math.abs(right.left - from.left),
    )[0];
  return next === undefined
    ? undefined
    : { x: next.left + (next.width - collisionRect.width) / 2, y: next.top + 8 };
};

/** The source whose workflow marks a column, as the first of several sources sharing it. */
const firstSource = (column: WorkBoardColumn): WorkSourceId | undefined =>
  column.statuses.keys().next().value;

/**
 * Gives Load more its column: open items' to the first open column holding cards (else the first
 * open one), done items' to the unfolded Done column (else the first unfolded closed one, else the
 * last unfolded column, so a search can still read further done items while they all stay folded).
 */
const withLoadMore = <
  Shown extends {
    readonly column: WorkBoardColumn;
    readonly folded: boolean;
    readonly shown: ReadonlyArray<unknown>;
  },
>(
  shown: ReadonlyArray<Shown>,
  loadMore: { readonly open?: ReactNode; readonly closed?: ReactNode } | undefined,
): ReadonlyArray<Shown & { readonly foot?: ReactNode }> => {
  const unfolded = shown.filter(({ column, folded }) => !folded && column.other !== true);
  const open = unfolded.filter(({ column }) => !column.closed);
  const closed = unfolded.filter(({ column }) => column.closed);
  const openAt = (open.find((entry) => entry.shown.length > 0) ?? open[0])?.column.key;
  const closedAt = (
    closed.find(({ column }) => column.status === "done") ??
    closed[0] ??
    unfolded.at(-1)
  )?.column.key;
  return shown.map((entry) => {
    const openFoot = entry.column.key === openAt ? loadMore?.open : undefined;
    const closedFoot = entry.column.key === closedAt ? loadMore?.closed : undefined;
    if (openFoot == null && closedFoot == null) return entry;
    return {
      ...entry,
      foot: (
        <>
          {openFoot}
          {closedFoot}
        </>
      ),
    };
  });
};

/**
 * Where a key takes focus from the card at `index` of `column`, given each column's card count
 * (a folded column counts none): null leaves it where it is.
 */
export function workBoardKeyStep(
  key: string,
  counts: ReadonlyArray<number>,
  column: number,
  index: number,
): { readonly column: number; readonly index: number } | null {
  const count = counts[column] ?? 0;
  const within = (next: number) =>
    next === index || next < 0 || next >= count ? null : { column, index: next };
  switch (key) {
    case "ArrowUp":
      return within(index - 1);
    case "ArrowDown":
      return within(index + 1);
    case "Home":
      return within(0);
    case "End":
      return within(count - 1);
    case "ArrowLeft":
    case "ArrowRight": {
      const step = key === "ArrowRight" ? 1 : -1;
      for (let next = column + step; next >= 0 && next < counts.length; next += step) {
        const cards = counts[next] ?? 0;
        if (cards > 0) return { column: next, index: Math.min(index, cards - 1) };
      }
      return null;
    }
    default:
      return null;
  }
}

/**
 * The Work board: one column per shown workflow status, a card per item. A card moves by dragging,
 * from the keyboard or through its Move to menu, all the same move: the status write the panel
 * makes, with its Undo. A column the card's source does not have refuses it. Move to also offers
 * the statuses the board does not show as columns.
 */
export function WorkBoard<Entry extends WorkBoardEntry>({
  environmentId,
  columns,
  entries,
  canMove,
  compact = false,
  openHidesBoard,
  openColumns,
  onToggleColumn,
  matchKey,
  counts,
  loadMore,
  isSelected,
  onSelect,
  metaOf,
  renderSignal,
  onStale,
  toastAnchor,
  revealCard,
  prioritySchemeOf,
  canEdit = false,
  onEdit,
  suggestionsOf,
  labelCountsOf,
  onNewItem,
  keptAs,
  workflowOf,
}: {
  environmentId: EnvironmentId;
  /** Every status's column, those not `shown` included, which only Move to offers. */
  columns: ReadonlyArray<WorkBoardColumn>;
  /** A source's own statuses in its order, which mark its columns and cards as its list rows. */
  workflowOf?: ((sourceId: WorkSourceId) => ReadonlyArray<WorkWorkflowStatus> | null) | undefined;
  entries: ReadonlyArray<Entry>;
  /** Whether this connection may write Work; without it the board only shows. */
  canMove: boolean;
  /**
   * An item is open beside the board: columns narrow to a card's readable width, and the open item
   * follows the card the arrow keys reach.
   */
  compact?: boolean;
  /** Read at a title's click: whether an open item replaces the board, as in a narrow Work area. */
  openHidesBoard?: (() => boolean) | undefined;
  /** Keys of the done and cancelled columns the owner unfolded. */
  openColumns: ReadonlySet<string>;
  onToggleColumn: (column: WorkBoardColumn) => void;
  /**
   * Names the search or filters on, if any: while one is, a closed column holding a match shows
   * unfolded, and a new one unfolds them again.
   */
  matchKey?: string | undefined;
  counts: {
    /** More open items exist than are loaded, so open counts are of those loaded so far. */
    readonly openMore: boolean;
    /** A source's open read failed, so empty open columns say nothing of what it holds. */
    readonly openFailed?: boolean | undefined;
    /** Done and cancelled items have been read, so their columns can count them. */
    readonly closedLoaded: boolean;
    readonly closedMore: boolean;
  };
  /**
   * Load more for open items, shown at the foot of the first open column holding cards, and for
   * done items, at the foot of the Done column.
   */
  loadMore?: { readonly open?: ReactNode; readonly closed?: ReactNode } | undefined;
  isSelected: (item: WorkItemSummary) => boolean;
  onSelect: (item: WorkItemSummary) => void;
  /** The item's list row meta: its place or blockers, priority, then labels. */
  metaOf?: (entry: Entry) => ReadonlyArray<WorkRowMetaPart>;
  /** The waiting mark the item's list row shows. */
  renderSignal: (entry: Entry) => ReactNode;
  /** The item's source's own priorities, which place a name Work does not know. */
  prioritySchemeOf?:
    | ((item: WorkItemSummary) => ReadonlyArray<WorkPriorityOption> | null)
    | undefined;
  onStale: () => void;
  /** Spans the open item panel's width, so the board keeps what it reveals clear of the panel. */
  toastAnchor: RefObject<HTMLElement | null>;
  /** A card to bring into view once it is on the board, as an item just created. */
  revealCard?: string | undefined;
  /** Whether this connection may write items: a card changes what its source can write. */
  canEdit?: boolean | undefined;
  onEdit?: WorkQuickUpdate | undefined;
  /** People to offer as assignees, by source. */
  suggestionsOf?: ((sourceId: WorkSourceId) => ReadonlyArray<WorkPerson>) | undefined;
  /** The labels a source's loaded items carry, which a card's label picker offers. */
  labelCountsOf?: ((sourceId: WorkSourceId) => ReadonlyMap<string, number>) | undefined;
  /** Opens New item, offered beside Nothing open; absent where this connection cannot create. */
  onNewItem?: (() => void) | undefined;
  /** Names the board, so coming back to it lands where it and its columns were scrolled. */
  keptAs?: string | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const toasts = useWorkToasts(toastAnchor);
  const setStatus = useAtomCommand(workCommands.setStatus);
  const restoreResult = useAtomCommand(workCommands.restoreResult);
  const readDetail = useAtomQueryRunner(workEnvironment.detail, {
    refresh: true,
    reportFailure: false,
  });
  const [pending, setPending] = useState<ReadonlyMap<string, WorkBoardPendingMove>>(new Map());
  const [dragging, setDragging] = useState<string | null>(null);
  // Empty columns the held card has been over: they stay wide until it is let go, so a column
  // never narrows back out from under the pointer.
  const [widened, setWidened] = useState<ReadonlySet<string>>(NO_COLUMNS);
  // Several transitions lead where the card went: the owner picks one, as in the panel.
  const [choice, setChoice] = useState<{
    readonly entry: Entry;
    readonly column: WorkBoardColumn | null;
    readonly candidates: ReadonlyArray<WorkTransition>;
    readonly undo?: WorkUndoing;
  } | null>(null);
  // A move the workflow refused for want of a comment: the owner writes one and sends it again.
  const [commenting, setCommenting] = useState<{
    readonly entry: Entry;
    readonly column: WorkBoardColumn | null;
    readonly transitionId: string;
    /** The tracker's refusal the dialog was opened from. */
    readonly reason: string;
    readonly error: string | null;
  } | null>(null);
  const [comment, setComment] = useState("");
  const [sendingComment, setSendingComment] = useState(false);
  // The transitions last read for each card, at the revision they were read for.
  const [read, setRead] = useState<
    ReadonlyMap<
      string,
      { readonly revision: string; readonly transitions: ReadonlyArray<WorkTransition> }
    >
  >(new Map());
  // Cards whose transitions are being read: their open Move to waits rather than regroup later.
  const [reading, setReading] = useState<ReadonlySet<string>>(new Set());
  // Matching closed columns the owner folded during this search.
  const [shut, setShut] = useState<{
    readonly matchKey: string | undefined;
    readonly columns: ReadonlySet<string>;
  }>({ matchKey, columns: new Set() });
  const shutColumns = shut.matchKey === matchKey ? shut.columns : NO_COLUMNS;
  const boardRef = useRef<HTMLDivElement>(null);
  useKeptScroll(boardRef, keptAs);
  // The board's scroll to a column while it runs: a toast raised meanwhile starts its timer after.
  const scrolling = useRef<{ readonly done: Promise<void>; readonly end: () => void } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cleanup only: a toast held for the board's scroll must not wait on a board that left
  useEffect(() => () => scrolling.current?.end(), []);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    // Enter opens the focused card, so only Space picks it up.
    useSensor(KeyboardSensor, {
      coordinateGetter: columnCoordinates,
      keyboardCodes: { start: ["Space"], cancel: ["Escape"], end: ["Space", "Enter"] },
    }),
  );

  const layout = workBoardLayout(columns, entries, (entry) => entry.item, pending);
  const columnWorkflow = (column: WorkBoardColumn) => {
    const sourceId = firstSource(column);
    return sourceId === undefined ? null : (workflowOf?.(sourceId) ?? null);
  };
  const openLayout = layout.filter(({ column }) => !column.closed);
  // Said only of the whole project: under a search or filter, it would mean no open match.
  const nothingOpen =
    matchKey === undefined &&
    !counts.openMore &&
    counts.openFailed !== true &&
    openLayout.length > 0 &&
    openLayout.every(({ entries: shown }) => shown.length === 0);
  const keyOf = (entry: Entry) => workItemRefString(entry.item.ref);
  const placed = new Map(
    layout.flatMap(({ column, entries: shown }) => shown.map((entry) => [keyOf(entry), column])),
  );
  const entryByKey = new Map(entries.map((entry) => [keyOf(entry), entry]));
  const columnByKey = new Map(
    [...columns, ...layout.map(({ column }) => column)].map((column) => [column.key, column]),
  );
  const columnName = (column: WorkBoardColumn) =>
    column.other
      ? gt`Other statuses`
      : column.own
        ? messages(STATUS_LABELS[column.status])
        : column.name;
  /** The column of the card's own status, which may be hidden: where Move to says it is. */
  const statusColumnOf = (entry: Entry, shownIn: WorkBoardColumn) =>
    workBoardStatusColumn(columns, entry.item, pending) ?? shownIn;
  const commentingTo = commenting?.column ? columnName(commenting.column) : null;
  const draggedSource = dragging === null ? null : (entryByKey.get(dragging)?.source ?? null);

  /**
   * Scrolls the column wholly into the part of the board the item panel leaves uncovered, and the
   * card into its column's view, and marks the card once.
   */
  const reveal = (columnKey: string, cardKey?: string) => {
    const board = boardRef.current;
    if (board === null) return;
    const shown = board.getBoundingClientRect();
    const panel = toastAnchor.current?.getBoundingClientRect();
    // A panel as wide as the board leaves nothing to scroll into; the column then fills the board.
    const right =
      panel !== undefined && panel.left > shown.left && panel.left < shown.right
        ? panel.left
        : shown.right;
    // A hidden status has no column; the card shows in another, which is the one to reveal.
    const node =
      board.querySelector(`[data-board-column="${CSS.escape(columnKey)}"]`) ??
      (cardKey === undefined
        ? null
        : (board
            .querySelector(`[data-work-item="${CSS.escape(cardKey)}"]`)
            ?.closest("[data-board-column]") ?? null));
    if (node !== null) {
      const rect = node.getBoundingClientRect();
      const delta = workRevealDelta(
        { start: rect.left, end: rect.right },
        { start: shown.left, end: right },
      );
      // The board rests only on a column's start: go on to the first start past the one needed.
      const left =
        delta <= 0
          ? delta
          : ([...board.querySelectorAll("[data-board-column]")]
              .map((column) => column.getBoundingClientRect().left - shown.left)
              .filter((start) => start >= delta - 1)
              .toSorted((a, b) => a - b)[0] ?? delta);
      if (left !== 0) {
        board.scrollBy({ left, behavior: "smooth" });
        followScroll(board);
      }
    }
    if (cardKey === undefined) return;
    const card = board.querySelector(`[data-work-item="${CSS.escape(cardKey)}"]`);
    if (card === null) return;
    const list = card.parentElement;
    if (list !== null) {
      const rect = card.getBoundingClientRect();
      const view = list.getBoundingClientRect();
      const top = workRevealDelta(
        { start: rect.top, end: rect.bottom },
        { start: view.top, end: view.bottom },
      );
      if (top !== 0) {
        list.scrollBy({ top, behavior: "smooth" });
        followScroll(board);
      }
    }
    card.animate(REVEAL_KEYFRAMES, { duration: 1600, easing: "ease-out" });
  };

  /** Notes when the board's smooth scroll ends; without `scrollend`, toasts do not wait for it. */
  const followScroll = (board: HTMLElement) => {
    if (scrolling.current !== null || !("onscrollend" in board)) return;
    let resolve = () => {};
    const done = new Promise<void>((settled) => {
      resolve = settled;
    });
    const end = () => {
      clearTimeout(limit);
      board.removeEventListener("scrollend", end, true);
      if (scrolling.current?.done === done) scrolling.current = null;
      resolve();
    };
    const limit = setTimeout(end, REVEAL_SCROLL_LIMIT_MS);
    board.addEventListener("scrollend", end, true);
    scrolling.current = { done, end };
  };

  // The card asked for, revealed once when it first shows: an item just created lands after a read.
  const revealed = useRef<string | null>(null);
  const revealColumn = revealCard === undefined ? undefined : placed.get(revealCard)?.key;
  const revealAsked = useEffectEvent((columnKey: string, cardKey: string) =>
    reveal(columnKey, cardKey),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the board's DOM once the card is rendered in it
  useEffect(() => {
    if (revealCard === undefined || revealColumn === undefined) return;
    if (revealed.current === revealCard) return;
    revealed.current = revealCard;
    revealAsked(revealColumn, revealCard);
  }, [revealCard, revealColumn, revealed]);

  // The open item's column, brought clear of the item panel once each time an item opens.
  const opened = entries.find((entry) => isSelected(entry.item));
  const openedKey = opened === undefined ? undefined : keyOf(opened);
  const openedColumn = openedKey === undefined ? undefined : placed.get(openedKey)?.key;
  const shownOpen = useRef<string | null>(null);
  const revealOpened = useEffectEvent((columnKey: string) => reveal(columnKey));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the board's DOM once the panel has laid out beside it
  useEffect(() => {
    if (openedKey === undefined) {
      shownOpen.current = null;
      return;
    }
    if (openedColumn === undefined || shownOpen.current === openedKey) return;
    shownOpen.current = openedKey;
    // A card just created is revealed above; a second scroll from the same place would overshoot.
    if (openedKey !== revealCard) revealOpened(openedColumn);
  }, [openedKey, openedColumn, revealCard, shownOpen]);

  const settlePending = (key: string) =>
    setPending((current) => {
      if (!current.has(key)) return current;
      const next = new Map(current);
      next.delete(key);
      return next;
    });

  /** Puts back a card that did not move; after a revealing move, the board returns to it. */
  const putBack = (entry: Entry, revealing: boolean) => {
    const key = keyOf(entry);
    if (!revealing) return settlePending(key);
    // Rendered at once so the mark lands on the card in its own column, not the one it left.
    flushSync(() => settlePending(key));
    const own = workBoardColumnOf(columns, entry.item);
    if (own !== null) reveal(own.key, key);
  };

  const loadTransitions = async (entry: Entry) => {
    const key = keyOf(entry);
    setReading((current) => new Set(current).add(key));
    const doneReading = () =>
      setReading((current) => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    // Settled in the same render as the transitions, so no open menu sees neither.
    const detail = await readDetail({ environmentId, input: { ref: entry.item.ref } }).then(
      (settled) => {
        if (settled._tag === "Success") {
          const { transitions } = settled.value;
          setRead((current) =>
            new Map(current).set(key, { revision: entry.item.revision, transitions }),
          );
        }
        doneReading();
        return settled;
      },
      (cause: unknown) => {
        doneReading();
        throw cause;
      },
    );
    if (detail._tag !== "Success") return detail;
    return { _tag: "Success" as const, value: detail.value.transitions };
  };

  /** A card's transitions, once read at its current revision. */
  const knownTransitions = (entry: Entry) => {
    const known = read.get(keyOf(entry));
    if (!entry.source.capabilities.transitions || known?.revision !== entry.item.revision) {
      return null;
    }
    return known.transitions;
  };

  /** The columns a card reaches from where it is, once its transitions have been read. */
  const reachableFrom = (entry: Entry, from: WorkBoardColumn | null) => {
    const known = knownTransitions(entry);
    return known === null
      ? null
      : workBoardReachable(columns, entry.item.ref.sourceId, known, from);
  };

  const openInTracker = (entry: Entry) => {
    const { url } = entry.item;
    return url === null
      ? {}
      : {
          actionProps: {
            children: gt`Open in ${{ source: SOURCE_KIND_LABELS[entry.item.kind] }}`,
            onClick: () =>
              void readLocalApi()
                ?.shell.openExternal(url)
                .catch(() => undefined),
          },
        };
  };

  /** A refusal's actions: Move with a comment where the move can carry one, else Open in Jira. */
  const refusalActions = (
    entry: Entry,
    column: WorkBoardColumn | null,
    transitionId: string | null,
    reason: string,
  ) => {
    const tracker = openInTracker(entry).actionProps;
    if (transitionId === null) return tracker === undefined ? {} : { actionProps: tracker };
    return {
      actionProps: {
        children: gt`Move with a comment`,
        onClick: () => {
          setComment("");
          setCommenting({ entry, column, transitionId, reason, error: null });
        },
      },
      ...(tracker === undefined ? {} : { data: { secondaryActionProps: tracker } }),
    };
  };

  const runUndo = async (entry: Entry, undo: WorkUndo): Promise<boolean> => {
    const outcome = await runWorkUndo(undo, {
      setStatus: (input) => setStatus({ environmentId, input }),
      restoreResult: (input) => restoreResult({ environmentId, input }),
      loadTransitions: () => loadTransitions(entry),
    });
    if (outcome._tag === "success") {
      const back = workBoardColumnOf(columns, entry.item);
      if (back !== null) reveal(back.key, keyOf(entry));
      return true;
    }
    if (outcome._tag === "candidates") {
      setChoice({
        entry,
        column: null,
        candidates: outcome.candidates,
        undo: {
          restoreRelease: undo.releaseId,
          ...(undo.statusName === undefined ? {} : { status: undo.statusName }),
          ...(undo.status?.expectedRevision === undefined
            ? {}
            : { expectedRevision: undo.status.expectedRevision }),
        },
      });
      return false;
    }
    const message = workUndoMessage(entry.item.key, outcome, messages);
    if (message !== null) {
      toasts.add({ type: "error", title: gt`Undo not applied`, description: message });
    }
    return false;
  };

  /**
   * Says how a status write ended, offering Show and the panel's Undo; a card that did not move
   * goes back. A card moved away from the pointer is `revealing`: the board takes the owner to it.
   */
  const settle = (
    entry: Entry,
    column: WorkBoardColumn | null,
    releaseId: string,
    outcome: WorkWriteOutcome<WorkItemSummary>,
    revealing: boolean,
    undoing?: WorkUndoing,
    transitionId?: string,
  ) => {
    const { item } = entry;
    const key = keyOf(entry);
    if (outcome._tag === "candidates") settlePending(key);
    else if (outcome._tag !== "success") putBack(entry, revealing && column !== null);
    switch (outcome._tag) {
      case "success": {
        const undo = workStatusUndo(item, outcome.value, releaseId);
        const landed = workBoardColumnOf(columns, outcome.value) ?? column;
        if (revealing && landed !== null) reveal(landed.key, key);
        toasts.add({
          type: "success",
          title: `${item.key}: ${outcome.value.nativeStatus?.name ?? messages(STATUS_LABELS[outcome.value.status])}`,
          ...(scrolling.current === null ? {} : { holdUntil: scrolling.current.done }),
          ...(undo === null
            ? {}
            : {
                undo: {
                  label: gt`Undo`,
                  undone: gt`Undone. ${{ key: item.key }} is back in ${{ status: item.nativeStatus?.name ?? messages(STATUS_LABELS[item.status]) }}`,
                  run: () =>
                    withStatusVersionCounts(
                      environmentId,
                      outcome.value,
                      item.status,
                      () => runUndo(entry, undo),
                      (undone) => undone,
                    ),
                },
              }),
          ...(landed === null
            ? {}
            : {
                data: {
                  secondaryActionProps: {
                    children: gt`Show`,
                    onClick: () => reveal(landed.key, key),
                  },
                },
              }),
        });
        return;
      }
      case "candidates":
        setChoice({
          entry,
          column,
          candidates: outcome.candidates,
          ...(undoing === undefined ? {} : { undo: undoing }),
        });
        return;
      case "stale":
        toasts.add({
          type: "error",
          title: gt`${{ key: item.key }} changed since it was loaded. It has been reloaded; try again.`,
        });
        onStale();
        return;
      case "failed":
        toasts.add({
          type: "error",
          title: gt`Could not move ${{ key: item.key }}`,
          description: outcome.message,
          ...refusalActions(
            entry,
            column,
            transitionId !== undefined && undoing === undefined && workMoveWantsComment(outcome)
              ? transitionId
              : null,
            outcome.message,
          ),
        });
    }
  };

  const refusal = (
    entry: Entry,
    outcome: WorkBoardMoveOutcome<WorkItemSummary>,
    column: WorkBoardColumn,
  ) => {
    const kind = SOURCE_KIND_LABELS[entry.source.kind];
    if (outcome._tag === "unread") return outcome.message ?? gt`The Work request failed.`;
    if (outcome._tag !== "refused") return null;
    switch (outcome.reason) {
      case "no-transition":
        return gt`No ${{ kind }} transition reaches ${{ status: columnName(column) }} from here.`;
      case "needs-fields":
        return gt`The ${{ transition: outcome.transition.name }} transition needs fields Work cannot fill; use ${{ kind }}.`;
      case "not-in-workflow":
        return null;
    }
  };

  /** A move from the menu or the keyboard is `revealing`; a dragged card is under the pointer. */
  const move = async (entry: Entry, column: WorkBoardColumn, revealing: boolean) => {
    const key = keyOf(entry);
    const from = workBoardStatusColumn(columns, entry.item, pending) ?? placed.get(key) ?? null;
    if (from?.key === column.key || !workBoardAccepts(column, entry.item.ref.sourceId)) return;
    const known = knownTransitions(entry);
    if (known !== null && workBoardUnreachable(column, entry.item.ref.sourceId, known)) {
      refuse(entry, { _tag: "refused", reason: "no-transition", transitions: known }, column, from);
      return;
    }
    if (revealing) reveal(column.key);
    setPending((current) =>
      new Map(current).set(key, { columnKey: column.key, revision: entry.item.revision }),
    );
    const releaseId = randomUUID();
    const outcome = await runWorkBoardMove({
      item: entry.item,
      source: entry.source,
      from,
      column,
      releaseId,
      loadTransitions: () => loadTransitions(entry),
      setStatus: (input) =>
        withStatusVersionCounts(environmentId, entry.item, column.status, () =>
          setStatus({ environmentId, input }),
        ),
    });
    if (outcome._tag === "written") {
      const { change } = outcome;
      return settle(
        entry,
        column,
        releaseId,
        outcome.outcome,
        revealing,
        undefined,
        "transitionId" in change ? change.transitionId : undefined,
      );
    }
    if (outcome._tag === "choose") {
      settlePending(key);
      setChoice({ entry, column, candidates: outcome.candidates });
      return;
    }
    putBack(entry, revealing);
    refuse(entry, outcome, column, from);
  };

  /** Says why a move did not happen, offering the statuses the card can reach instead. */
  const refuse = (
    entry: Entry,
    outcome: WorkBoardMoveOutcome<WorkItemSummary>,
    column: WorkBoardColumn,
    from: WorkBoardColumn | null,
  ) => {
    const reason = refusal(entry, outcome, column);
    if (reason === null) return;
    const tracked = outcome._tag === "refused" && outcome.reason !== "not-in-workflow";
    const commentable =
      outcome._tag === "refused" &&
      outcome.reason === "needs-fields" &&
      workMoveWantsComment({ _tag: "needs-fields", transition: outcome.transition })
        ? outcome.transition.id
        : null;
    const instead =
      outcome._tag === "refused" && outcome.reason === "no-transition"
        ? workBoardReachable(columns, entry.item.ref.sourceId, outcome.transitions, from)
            .filter((other) => other.key !== column.key)
            .slice(0, REACHABLE_OFFERED)
        : [];
    toasts.add({
      type: "error",
      title: gt`Could not move ${{ key: entry.item.key }}`,
      description: reason,
      ...(tracked ? refusalActions(entry, column, commentable, reason) : {}),
      ...(instead.length === 0
        ? {}
        : {
            data: {
              additionalActions: instead.map((other) => ({
                id: other.key,
                props: {
                  children: columnName(other),
                  onClick: () => void move(entry, other, true),
                },
              })),
            },
          }),
    });
  };

  const pick = async (transition: WorkTransition) => {
    if (choice === null) return;
    const { entry, column, undo } = choice;
    setChoice(null);
    const key = keyOf(entry);
    if (column !== null) {
      reveal(column.key);
      setPending((current) =>
        new Map(current).set(key, { columnKey: column.key, revision: entry.item.revision }),
      );
    }
    const releaseId = randomUUID();
    const outcome = workWriteOutcome(
      await withStatusVersionCounts(environmentId, entry.item, transition.to, () =>
        setStatus({
          environmentId,
          input: workStatusInput(
            { ref: entry.item.ref, revision: undo?.expectedRevision ?? entry.item.revision },
            { transitionId: transition.id },
            { releaseId, ...(undo === undefined ? {} : { restoreRelease: undo.restoreRelease }) },
          ),
        }),
      ),
    );
    settle(entry, column, releaseId, outcome, true, undo, transition.id);
  };

  /** Sends the refused move again with the comment; a second refusal keeps the text and says why. */
  const moveWithComment = async () => {
    const text = comment.trim();
    if (commenting === null || sendingComment || text.length === 0) return;
    const { column, transitionId } = commenting;
    const key = keyOf(commenting.entry);
    const entry = entryByKey.get(key) ?? commenting.entry;
    setSendingComment(true);
    if (column !== null) {
      setPending((current) =>
        new Map(current).set(key, { columnKey: column.key, revision: entry.item.revision }),
      );
    }
    const releaseId = randomUUID();
    const outcome = workWriteOutcome(
      await withStatusVersionCounts(environmentId, entry.item, column?.status ?? null, () =>
        setStatus({
          environmentId,
          input: {
            ...workStatusInput(entry.item, { transitionId }, { releaseId }),
            comment: text,
          },
        }),
      ),
    );
    setSendingComment(false);
    if (outcome._tag === "failed") {
      settlePending(key);
      setCommenting({ ...commenting, entry, error: outcome.message });
      return;
    }
    setCommenting(null);
    settle(entry, column, releaseId, outcome, true);
  };

  const onDragStart = ({ active }: DragStartEvent) => setDragging(String(active.id));
  const onDragOver = ({ over }: DragOverEvent) => {
    if (over === null || widened.has(String(over.id))) return;
    setWidened(new Set(widened).add(String(over.id)));
  };
  const endDrag = () => {
    setDragging(null);
    setWidened(NO_COLUMNS);
  };
  const onDragEnd = ({ active, over, activatorEvent }: DragEndEvent) => {
    endDrag();
    const entry = entryByKey.get(String(active.id));
    const column = over === null ? undefined : columnByKey.get(String(over.id));
    const fromKeyboard = activatorEvent.type.startsWith("key");
    // Dropped back where it sits, though that column may name another of its Work statuses.
    if (column === undefined || placed.get(String(active.id))?.key === column.key) return;
    if (entry !== undefined) void move(entry, column, fromKeyboard);
  };
  const labelOf = (id: string | number) => entryByKey.get(String(id))?.item.key ?? String(id);
  const overName = (id: string | number) => {
    const column = columnByKey.get(String(id));
    return column === undefined ? String(id) : columnName(column);
  };
  const draggedEntry = dragging === null ? undefined : entryByKey.get(dragging);

  /** Arrows, Home and End walk the cards as in the list; the open item follows the focused card. */
  const onBoardKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (dragging !== null || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
      return;
    }
    const cards = [...event.currentTarget.querySelectorAll("[data-board-column]")].map(
      (section) => [...section.querySelectorAll<HTMLElement>("[data-board-card]")],
    );
    const column = cards.findIndex((shown) => shown.includes(event.target as HTMLElement));
    if (column === -1) return;
    const index = cards[column]!.indexOf(event.target as HTMLElement);
    const next = workBoardKeyStep(
      event.key,
      cards.map((shown) => shown.length),
      column,
      index,
    );
    if (next === null) return;
    event.preventDefault();
    const target = cards[next.column]![next.index]!;
    target.focus();
    if (!compact) return;
    const key = target.closest("[data-work-item]")?.getAttribute("data-work-item");
    const entry = key == null ? undefined : entryByKey.get(key);
    if (entry !== undefined) onSelect(entry.item);
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={boardCollision}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragCancel={endDrag}
      onDragEnd={onDragEnd}
      accessibility={{
        screenReaderInstructions: {
          draggable: gt`To move a card, press Space. Use the left and right arrow keys to choose a column, then press Space or Enter to drop it there, or Escape to cancel.`,
        },
        announcements: {
          onDragStart: ({ active }) => gt`Picked up ${{ key: labelOf(active.id) }}.`,
          onDragOver: ({ active, over }) =>
            over === null
              ? undefined
              : gt`${{ key: labelOf(active.id) }} is over ${{ status: overName(over.id) }}.`,
          onDragEnd: ({ active, over }) =>
            over === null
              ? gt`${{ key: labelOf(active.id) }} was put back.`
              : gt`${{ key: labelOf(active.id) }} was dropped on ${{ status: overName(over.id) }}.`,
          onDragCancel: ({ active }) => gt`${{ key: labelOf(active.id) }} was put back.`,
        },
      }}
    >
      <div className="flex min-h-64 min-w-0 flex-1">
        <div
          ref={boardRef}
          className={cn(
            // Columns stretch to the board's height, so a drop anywhere under a column lands in it.
            "-mx-1 flex min-h-64 min-w-0 overflow-x-auto px-1 pb-2 outline-none",
            // With nothing open the columns keep to their headers, leaving the rest to Nothing open.
            nothingOpen ? "max-w-full" : "flex-1",
            compact ? "gap-2" : "gap-3",
            // Rests on a column's start, never mid-column; off while a drag scrolls it bit by bit.
            dragging === null && "snap-x snap-mandatory",
          )}
          role="list"
          aria-label={gt`Work board`}
          data-work-items
          tabIndex={-1}
          onKeyDown={onBoardKeyDown}
        >
          {withLoadMore(
            layout
              .map(({ column, entries: shown }) => {
                const matched = matchKey !== undefined && column.closed && shown.length > 0;
                const folded =
                  column.closed &&
                  (matched ? shutColumns.has(column.key) : !openColumns.has(column.key));
                return { column, shown, matched, folded };
              })
              // Folded columns follow the open ones, which share the board's width between them.
              .toSorted((left, right) => Number(left.folded) - Number(right.folded)),
            loadMore,
          ).map(({ column, shown, matched, folded, foot }) => {
            const accepts =
              draggedSource === null || workBoardAccepts(column, draggedSource.sourceId);
            const count = column.other
              ? `${shown.length}${counts.openMore ? "+" : ""}`
              : column.closed
                ? counts.closedLoaded
                  ? `${shown.length}${counts.closedMore ? "+" : ""}`
                  : null
                : `${shown.length}${counts.openMore ? "+" : ""}`;
            return (
              <WorkBoardColumnView
                key={column.key}
                keptAs={keptAs && `${keptAs}|${column.key}`}
                column={column}
                name={columnName(column)}
                mark={workStatusMark(workColumnStatus(column), columnWorkflow(column))}
                count={count}
                folded={folded}
                empty={shown.length === 0 && !widened.has(column.key)}
                foot={foot}
                compact={compact}
                holding={draggedSource !== null}
                accepts={accepts}
                onToggle={() => {
                  if (!matched) return onToggleColumn(column);
                  const next = new Set(shutColumns);
                  if (!next.delete(column.key)) {
                    next.add(column.key);
                    // Folded here, it stays folded once the search clears.
                    if (openColumns.has(column.key)) onToggleColumn(column);
                  }
                  setShut({ matchKey, columns: next });
                }}
              >
                {folded
                  ? null
                  : shown.map((entry) => {
                      const own = statusColumnOf(entry, column);
                      return (
                        <WorkBoardCard
                          key={keyOf(entry)}
                          environmentId={environmentId}
                          id={keyOf(entry)}
                          item={entry.item}
                          status={
                            own.key !== column.key || column.other
                              ? {
                                  name:
                                    own.key !== column.key
                                      ? columnName(own)
                                      : (entry.item.nativeStatus?.name ??
                                        messages(STATUS_LABELS[entry.item.status])),
                                  mark: workStatusMark(
                                    workItemStatus(entry.item),
                                    workflowOf?.(entry.item.ref.sourceId) ?? null,
                                  ),
                                }
                              : undefined
                          }
                          source={entry.source}
                          movable={canMove && entry.item.invalid === null}
                          canEdit={canEdit}
                          onEdit={onEdit}
                          suggestionsOf={suggestionsOf}
                          labelCountsOf={labelCountsOf}
                          // Opening an item compacts the columns, moving the card it was opened from.
                          holdOpen={() => !compact || openHidesBoard?.() === true}
                          dragging={dragging === keyOf(entry)}
                          selected={isSelected(entry.item)}
                          meta={metaOf?.(entry) ?? NO_META}
                          signal={renderSignal(entry)}
                          priorityScheme={prioritySchemeOf?.(entry.item) ?? null}
                          move={workMoveTargets(
                            columns,
                            entry.item.ref.sourceId,
                            own,
                            knownTransitions(entry),
                            columnName,
                            workflowOf?.(entry.item.ref.sourceId) ?? null,
                          )}
                          reading={reading.has(keyOf(entry))}
                          onMenuOpen={() => {
                            if (
                              reachableFrom(entry, own) === null &&
                              entry.source.capabilities.transitions
                            ) {
                              void loadTransitions(entry);
                            }
                          }}
                          onMove={(targetKey) => {
                            const target = columnByKey.get(targetKey);
                            if (target !== undefined) void move(entry, target, true);
                          }}
                          onSelect={() => onSelect(entry.item)}
                        />
                      );
                    })}
              </WorkBoardColumnView>
            );
          })}
        </div>
        {nothingOpen ? (
          <div
            className="flex flex-1 flex-col items-center justify-center gap-3 px-4 pb-2 text-muted-foreground text-sm"
            data-nothing-open
          >
            <p>
              <T>Nothing open</T>
            </p>
            {onNewItem === undefined ? null : (
              <Button size="sm" variant="outline" onClick={onNewItem}>
                <PlusIcon />
                <T>New item</T>
              </Button>
            )}
          </div>
        ) : null}
      </div>
      <DragOverlay dropAnimation={null}>
        {draggedEntry === undefined ? null : (
          <WorkBoardCardFace
            environmentId={environmentId}
            item={draggedEntry.item}
            meta={metaOf?.(draggedEntry) ?? NO_META}
            signal={renderSignal(draggedEntry)}
            priorityScheme={prioritySchemeOf?.(draggedEntry.item) ?? null}
            controls={false}
          />
        )}
      </DragOverlay>
      <Dialog open={choice !== null} onOpenChange={(open) => (open ? undefined : setChoice(null))}>
        <DialogPopup className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              <T>Choose a transition</T>
            </DialogTitle>
            <DialogDescription>{choice?.entry.item.key}</DialogDescription>
          </DialogHeader>
          <DialogPanel>
            {choice === null ? null : (
              <WorkTransitionChoices
                candidates={choice.candidates}
                status={choice.undo?.status}
                onPick={(transition) => void pick(transition)}
              />
            )}
          </DialogPanel>
        </DialogPopup>
      </Dialog>
      <Dialog
        open={commenting !== null}
        onOpenChange={(open) => (open || sendingComment ? undefined : setCommenting(null))}
      >
        <DialogPopup className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              {commentingTo === null
                ? gt`Move ${{ key: commenting?.entry.item.key ?? "" }} with a comment`
                : gt`Move ${{ key: commenting?.entry.item.key ?? "" }} to ${{ status: commentingTo }}`}
            </DialogTitle>
            <DialogDescription>{commenting?.reason}</DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <Textarea
              aria-label={gt`Comment`}
              placeholder={gt`Why it moves`}
              value={comment}
              onChange={(event) => setComment(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  void moveWithComment();
                }
              }}
            />
            {commenting?.error ? (
              <p role="alert" className="text-destructive text-xs">
                {commenting.error}
              </p>
            ) : null}
          </DialogPanel>
          <DialogFooter>
            <Button
              variant="outline"
              size="sm"
              disabled={sendingComment}
              onClick={() => setCommenting(null)}
            >
              <T>Cancel</T>
            </Button>
            <Button
              size="sm"
              disabled={sendingComment || comment.trim().length === 0}
              onClick={() => void moveWithComment()}
            >
              {commentingTo === null ? (
                <T context="sends a status change with the comment typed above">Move</T>
              ) : (
                gt`Move to ${{ status: commentingTo }}`
              )}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </DndContext>
  );
}

function WorkBoardColumnView({
  keptAs,
  column,
  name,
  mark,
  count,
  folded,
  empty,
  foot,
  compact,
  holding,
  accepts,
  onToggle,
  children,
}: {
  keptAs: string | undefined;
  column: WorkBoardColumn;
  name: string;
  mark: WorkStatusMarkKind;
  /** Null until the column's items have been read. */
  count: string | null;
  folded: boolean;
  /** Holds no card and no held card has been over it, so it narrows to its header. */
  empty: boolean;
  /** Load more, at the foot of its cards. */
  foot?: ReactNode;
  compact: boolean;
  /** True while a card is being dragged. */
  holding: boolean;
  /** False while a card its source cannot take is held. */
  accepts: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: column.key, disabled: !accepts });
  const cardsRef = useRef<HTMLDivElement>(null);
  useKeptScroll(cardsRef, folded ? undefined : keptAs);
  const narrow = !folded && empty && foot == null;
  const header = (
    <>
      <WorkStatusMark mark={mark} />
      <span className="min-w-0 truncate">{name}</span>
      {count === null ? null : <span className="tabular-nums text-muted-foreground">{count}</span>}
    </>
  );
  return (
    <section
      ref={setNodeRef}
      role="listitem"
      aria-label={name}
      data-board-column={column.key}
      data-narrow={narrow ? true : undefined}
      aria-disabled={accepts ? undefined : true}
      className={cn(
        "flex min-h-0 snap-start flex-col rounded-lg transition-opacity",
        // Open columns share the board's whole width, scrolling below a readable minimum. An empty
        // one narrows to its header and count, widening once a held card is over it. A folded one
        // is only its header, and a full-height drop zone while it can take the card.
        folded
          ? cn("max-w-48 shrink-0", holding && accepts ? "bg-muted/40" : "self-start")
          : narrow
            ? "w-40 shrink-0 bg-muted/40"
            : cn("flex-1 basis-0 bg-muted/40", compact ? "min-w-56" : "min-w-72"),
        !accepts && "opacity-40",
        isOver && accepts && "ring-1 ring-ring",
      )}
    >
      {column.closed ? (
        <button
          type="button"
          aria-expanded={!folded}
          onClick={onToggle}
          className="flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <FdDisclosureChevron open={!folded} />
          {header}
        </button>
      ) : (
        <h3 className="flex items-center gap-2 px-3 py-2 text-xs font-medium">{header}</h3>
      )}
      {folded ? null : (
        <div
          ref={cardsRef}
          className="flex min-h-16 flex-1 flex-col gap-2 overflow-y-auto px-2 pt-0.5 pb-2"
        >
          {children}
          {foot}
        </div>
      )}
    </section>
  );
}

/**
 * A card as it shows: its key and title, then its meta line. On the board the key and title are the
 * card's button (`opener`), stretched over the whole card, and the meta's own controls sit above
 * it; the dragged copy is drawn without either.
 */
function WorkBoardCardFace({
  environmentId,
  item,
  status,
  meta,
  signal,
  controls,
  priorityScheme,
  opener,
  titleEditor,
  metaEdit,
  metaId,
  selected = false,
}: {
  environmentId: EnvironmentId;
  item: WorkItemSummary;
  priorityScheme: ReadonlyArray<WorkPriorityOption> | null;
  /** The card's own status, where the column it sits in names another. */
  status?: { readonly name: string; readonly mark: WorkStatusMarkKind } | undefined;
  meta: ReadonlyArray<WorkRowMetaPart>;
  signal: ReactNode;
  /**
   * Leaves room on the key's line for Move to while it shows: as a fine pointer hovers or the
   * card has focus, so the key stays whole otherwise.
   */
  controls: boolean;
  /** The props of the button the key and title are drawn in; without it they are plain text. */
  opener?: ComponentProps<"button"> | undefined;
  /** Shown in place of the key and title's button while the title is edited. */
  titleEditor?: ReactNode;
  metaEdit?: WorkRowMetaEdit | null | undefined;
  metaId?: string | undefined;
  selected?: boolean | undefined;
}) {
  const heading = (title: ReactNode) => (
    <>
      <span
        className={cn(
          "block truncate font-mono text-xs tabular-nums text-muted-foreground",
          controls && "pointer-coarse:pe-7 group-focus-within/card:pe-7 group-hover/card:pe-7",
        )}
      >
        {workItemKeyLabel(item)}
      </span>
      {title}
    </>
  );
  return (
    <span
      className={cn(
        "flex min-w-0 flex-col gap-1 rounded-lg border bg-card px-3 py-2.5 text-left shadow-xs/5 transition-colors",
        opener !== undefined && "has-[[data-board-card]:focus-visible]:border-ring",
        opener !== undefined && (selected ? "bg-accent" : "group-hover/card:bg-accent/60"),
      )}
    >
      {titleEditor != null ? (
        heading(titleEditor)
      ) : opener === undefined ? (
        heading(
          <span className={cn("line-clamp-3 text-sm", item.blocked && "text-muted-foreground")}>
            {item.title}
          </span>,
        )
      ) : (
        <button
          type="button"
          data-board-card
          {...opener}
          className="block w-full cursor-pointer text-left outline-none after:absolute after:inset-0 after:rounded-md"
        >
          {heading(
            <span
              className={cn(
                "mt-1 line-clamp-3 block text-sm",
                item.blocked && "text-muted-foreground",
              )}
            >
              {item.title}
            </span>,
          )}
        </button>
      )}
      <span
        id={metaId}
        className={cn(
          "flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 pt-0.5 text-2xs text-muted-foreground",
          opener !== undefined && "pointer-events-none relative z-10",
        )}
      >
        {status === undefined ? null : (
          <span className="flex min-w-0 items-center gap-1" data-card-status>
            <WorkStatusMark mark={status.mark} className="size-3" />
            <span className="truncate">{status.name}</span>
          </span>
        )}
        <WorkRowPriority parts={meta} scheme={priorityScheme} edit={metaEdit} folded />
        {/* The labels give way first; what follows them keeps the card's right edge. */}
        <span className="flex min-w-8 flex-1 basis-0">
          <WorkRowDetails parts={meta} labels={item.labels} edit={metaEdit} folded />
        </span>
        <WorkRowPlace parts={meta} />
        <WorkRowAssignee parts={meta} edit={metaEdit} folded />
        <WorkUnsentCommentMark environmentId={environmentId} itemRef={item.ref} />
        {signal}
      </span>
    </span>
  );
}

function WorkBoardCard({
  environmentId,
  id,
  source,
  item,
  status,
  meta,
  movable,
  dragging,
  selected,
  signal,
  priorityScheme,
  move,
  reading,
  onMenuOpen,
  onMove,
  onSelect,
  canEdit,
  onEdit,
  suggestionsOf,
  labelCountsOf,
  holdOpen,
}: {
  environmentId: EnvironmentId;
  id: string;
  source: WorkSource;
  item: WorkItemSummary;
  status: { readonly name: string; readonly mark: WorkStatusMarkKind } | undefined;
  meta: ReadonlyArray<WorkRowMetaPart>;
  movable: boolean;
  dragging: boolean;
  selected: boolean;
  signal: ReactNode;
  priorityScheme: ReadonlyArray<WorkPriorityOption> | null;
  /** Where the card is and the columns it can move to, for Move to. */
  move: WorkMoveTargets;
  /** Its transitions are being read. */
  reading: boolean;
  onMenuOpen: () => void;
  onMove: (columnKey: string) => void;
  onSelect: () => void;
  canEdit: boolean;
  onEdit: WorkQuickUpdate | undefined;
  suggestionsOf: ((sourceId: WorkSourceId) => ReadonlyArray<WorkPerson>) | undefined;
  labelCountsOf: ((sourceId: WorkSourceId) => ReadonlyMap<string, number>) | undefined;
  holdOpen: () => boolean;
}) {
  const gt = useGT();
  const { attributes, listeners, setNodeRef, setActivatorNodeRef } = useDraggable({
    id,
    disabled: !movable,
  });
  const [open, setOpen] = useState(false);
  // The rows an open menu has drawn keep their places until it closes, whatever a read returns.
  const [drawn, setDrawn] = useState<WorkMoveRows | null>(null);
  const { current, targets, reachable } = move;
  const waiting = reachable === null && reading;
  const fresh = workMoveRows(move);
  if (open && drawn === null && !waiting) setDrawn(fresh);
  const opener = useRef<HTMLButtonElement | null>(null);
  const metaId = useId();
  const edits = useWorkItemQuickEdit({
    environmentId,
    source,
    item,
    canWrite: canEdit && onEdit !== undefined,
    priorities: priorityScheme,
    suggestions: () => suggestionsOf?.(item.ref.sourceId) ?? [],
    update: onEdit ?? NO_EDIT,
    labelCounts: labelCountsOf === undefined ? undefined : () => labelCountsOf(item.ref.sourceId),
    focusTarget: () => opener.current,
    status: movable ? () => ({ move, loading: waiting, onOpen: onMenuOpen, onMove }) : null,
    holdOpen,
  });
  return (
    <div
      ref={setNodeRef}
      data-work-item={id}
      onPointerDown={
        movable ? (listeners?.onPointerDown as PointerEventHandler | undefined) : undefined
      }
      onContextMenu={edits.onContextMenu}
      onKeyDown={edits.onKeyDown}
      className={cn("group/card group/work-item relative rounded-md", dragging && "opacity-40")}
    >
      <WorkBoardCardFace
        environmentId={environmentId}
        item={item}
        status={status}
        meta={meta}
        signal={signal}
        priorityScheme={priorityScheme}
        controls={movable}
        selected={selected}
        metaEdit={edits.metaEdit}
        metaId={metaId}
        titleEditor={edits.titleEditor}
        opener={{
          ...(movable ? attributes : {}),
          ref: (node: HTMLButtonElement | null) => {
            opener.current = node;
            setActivatorNodeRef(node);
          },
          onKeyDown: movable
            ? (listeners?.onKeyDown as KeyboardEventHandler | undefined)
            : undefined,
          "aria-current": selected ? "true" : undefined,
          "aria-describedby": metaId,
          onClick: edits.select(onSelect),
          onMouseDown: edits.press,
        }}
      />
      {/* The menu's popups pass their pointer up through the card, which must not drag. */}
      <span className="contents" onPointerDown={(event) => event.stopPropagation()}>
        {edits.menu}
      </span>
      {movable ? (
        <div
          data-card-actions
          className={cn(
            "absolute end-1.5 top-1.5 flex items-center",
            // Kept shown while Move to is open: its menu takes focus out of the card.
            "pointer-fine:opacity-0 pointer-fine:group-focus-within/card:opacity-100 pointer-fine:group-hover/card:opacity-100 pointer-fine:has-[[data-popup-open]]:opacity-100",
          )}
        >
          <Menu
            onOpenChange={(opened) => {
              setOpen(opened);
              if (!opened) return;
              setDrawn(null);
              onMenuOpen();
            }}
          >
            <MenuTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`Move ${{ key: item.key }} to`}
                  disabled={targets.length === 0}
                />
              }
            >
              <ArrowRightLeftIcon />
            </MenuTrigger>
            <MenuPopup align="end">
              <WorkMoveMenuItems
                current={current}
                targets={targets}
                rows={drawn ?? fresh}
                loading={waiting && drawn === null}
                onMove={onMove}
              />
            </MenuPopup>
          </Menu>
        </div>
      ) : null}
    </div>
  );
}

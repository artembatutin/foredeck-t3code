import {
  runWorkBoardMove,
  type WorkBoardColumn,
  workBoardColumnOf,
  workWriteOutcome,
  type WorkWriteOutcome,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  type WorkItemField,
  type WorkItemPatch,
  type WorkItemSummary,
  type WorkPerson,
  type WorkPriorityOption,
  type WorkSource,
  workItemRefString,
} from "@t3tools/contracts/fd/work-management";
import { T, useGT, useMessages } from "gt-react";
import { EllipsisIcon } from "lucide-react";
import {
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";

import { Button } from "../../components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { Input } from "../../components/ui/input";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../../components/ui/menu";
import { openContextMenuFromKeyboard } from "../../contextMenuSource";
import { useStableCallback } from "../../hooks/useStableCallback";
import { randomUUID } from "../../lib/utils";
import { useAtomCommand } from "../../state/use-atom-command";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import { consumeEditEscape } from "./editEscape";
import { STATUS_LABELS } from "./shared";
import { workCommands, workEnvironment } from "./state";
import { useWorkToasts } from "./useWorkToasts";
import { withStatusVersionCounts } from "./versionCounts";
import { type WorkFieldShown, WorkPriorityItems } from "./WorkItemFields";
import { WorkMoveMenuItems, workMoveRows, type WorkMoveTargets } from "./WorkMoveMenu";
import type { WorkRowMetaEdit } from "./WorkRowMeta";

/** What an edit from a row or card shows until its write lands: its fields, or a new title. */
export type WorkQuickShown = WorkFieldShown & { readonly title?: string };

/** Writes a row's or card's edit, showing `shown` at once; a failed write takes it back. */
export type WorkQuickUpdate = (
  environmentId: EnvironmentId,
  item: WorkItemSummary,
  patch: Omit<WorkItemPatch, "ref">,
  shown: WorkQuickShown,
) => Promise<WorkWriteOutcome<unknown>>;

/** The item as an edit shows it. */
export const withWorkQuickShown = (
  item: WorkItemSummary,
  shown: WorkQuickShown,
): WorkItemSummary => {
  const { nativePriority, ...rest } = item;
  const native = shown.nativePriority === undefined ? nativePriority : shown.nativePriority;
  return {
    ...rest,
    ...(native === undefined || native === null ? {} : { nativePriority: native }),
    ...(shown.priority === undefined ? {} : { priority: shown.priority.level }),
    ...(shown.assignee === undefined ? {} : { assignee: shown.assignee }),
    ...(shown.labels === undefined ? {} : { labels: shown.labels }),
    ...(shown.title === undefined ? {} : { title: shown.title }),
  };
};

/** An item's writes still shown over the revision they were made on, oldest first. */
type WorkQuickPending = {
  readonly revision: string;
  readonly writes: ReadonlyArray<{ readonly shown: WorkQuickShown }>;
};

/**
 * Edits made from the list's rows and the board's cards. Each shows at once, over the item read at
 * the revision it was made on; once a read brings another revision, the read wins. A failed write
 * takes its edit back and says why.
 */
export function useWorkQuickEdits({
  onStale,
  toastAnchor,
}: {
  onStale: () => void;
  toastAnchor: RefObject<HTMLElement | null>;
}): {
  readonly shown: (item: WorkItemSummary) => WorkItemSummary;
  readonly update: WorkQuickUpdate;
} {
  const gt = useGT();
  const toasts = useWorkToasts(toastAnchor);
  const updateItem = useAtomCommand(workCommands.updateItem);
  const [pending, setPending] = useState<ReadonlyMap<string, WorkQuickPending>>(new Map());
  const shown = (item: WorkItemSummary) => {
    const edits = pending.get(workItemRefString(item.ref));
    return edits === undefined || edits.revision !== item.revision
      ? item
      : withWorkQuickShown(
          item,
          edits.writes.reduce<WorkQuickShown>((all, write) => Object.assign(all, write.shown), {}),
        );
  };
  const update = useStableCallback<Parameters<WorkQuickUpdate>, ReturnType<WorkQuickUpdate>>(
    async (environmentId, item, patch, edit) => {
      const key = workItemRefString(item.ref);
      // Its own entry, so a failure takes back this write and not a later one to the same field.
      const write = { shown: edit };
      setPending((current) => {
        const earlier = current.get(key);
        const kept = earlier?.revision === item.revision ? earlier.writes : [];
        return new Map(current).set(key, { revision: item.revision, writes: [...kept, write] });
      });
      const outcome = workWriteOutcome(
        await updateItem({ environmentId, input: { ref: item.ref, ...patch } }),
      );
      if (outcome._tag === "success" || outcome._tag === "candidates") return outcome;
      setPending((current) => {
        const earlier = current.get(key);
        if (earlier === undefined) return current;
        const next = new Map(current);
        const writes = earlier.writes.filter((other) => other !== write);
        if (writes.length === 0) next.delete(key);
        else next.set(key, { ...earlier, writes });
        return next;
      });
      if (outcome._tag === "stale") {
        toasts.add({
          type: "error",
          title: gt`${{ key: item.key }} changed since it was loaded. It has been reloaded; try again.`,
        });
        onStale();
      } else {
        toasts.add({
          type: "error",
          title: gt`Could not change ${{ key: item.key }}`,
          description: outcome.message,
        });
      }
      return outcome;
    },
  );
  return { shown, update };
}

/**
 * Status moves from the list's right-click menu: the board's move, by the same workflow. A move
 * the item's panel must finish, as a choice of transitions or a comment, opens the item.
 */
export function useWorkListStatusMoves({
  onStale,
  openItem,
  toastAnchor,
}: {
  onStale: () => void;
  openItem: (item: WorkItemSummary) => void;
  toastAnchor: RefObject<HTMLElement | null>;
}) {
  const gt = useGT();
  const messages = useMessages();
  const toasts = useWorkToasts(toastAnchor);
  const setStatus = useAtomCommand(workCommands.setStatus);
  const readDetail = useAtomQueryRunner(workEnvironment.detail, {
    refresh: true,
    reportFailure: false,
  });
  const columnName = (column: WorkBoardColumn) =>
    column.own ? messages(STATUS_LABELS[column.status]) : column.name;
  const move = useStableCallback(
    async (
      environmentId: EnvironmentId,
      source: WorkSource,
      item: WorkItemSummary,
      columns: ReadonlyArray<WorkBoardColumn>,
      to: string,
    ) => {
      const column = columns.find((candidate) => candidate.key === to);
      if (column === undefined) return;
      const outcome = await runWorkBoardMove({
        item,
        source,
        from: workBoardColumnOf(columns, item),
        column,
        releaseId: randomUUID(),
        loadTransitions: async () => {
          const read = await readDetail({ environmentId, input: { ref: item.ref } });
          return read._tag === "Success"
            ? { _tag: "Success" as const, value: read.value.transitions }
            : read;
        },
        setStatus: (input) =>
          withStatusVersionCounts(environmentId, item, column.status, () =>
            setStatus({ environmentId, input }),
          ),
      });
      const openInPanel = {
        actionProps: { children: gt`Open ${{ key: item.key }}`, onClick: () => openItem(item) },
      };
      if (outcome._tag === "stay") return;
      if (outcome._tag === "written") {
        const written = outcome.outcome;
        switch (written._tag) {
          case "success":
            toasts.add({
              type: "success",
              title: `${item.key}: ${written.value.nativeStatus?.name ?? messages(STATUS_LABELS[written.value.status])}`,
            });
            return;
          case "stale":
            toasts.add({
              type: "error",
              title: gt`${{ key: item.key }} changed since it was loaded. It has been reloaded; try again.`,
            });
            onStale();
            return;
          case "candidates":
            openItem(item);
            return;
          case "failed":
            toasts.add({
              type: "error",
              title: gt`Could not move ${{ key: item.key }}`,
              description: written.message,
              ...openInPanel,
            });
            return;
        }
      }
      if (outcome._tag === "choose") {
        openItem(item);
        return;
      }
      toasts.add({
        type: "error",
        title: gt`Could not move ${{ key: item.key }}`,
        description:
          outcome._tag === "unread"
            ? (outcome.message ?? gt`The Work request failed.`)
            : outcome.reason === "no-transition"
              ? gt`No transition reaches ${{ status: columnName(column) }} from here.`
              : outcome.reason === "needs-fields"
                ? gt`The ${{ transition: outcome.transition.name }} transition needs fields Work cannot fill.`
                : gt`${{ status: columnName(column) }} is not in this item's workflow.`,
        ...(outcome._tag === "refused" && outcome.reason === "needs-fields" ? openInPanel : {}),
      });
    },
  );
  return { columnName, move };
}

/** The right-click menu's Status: where the item can move, or null where it cannot here. */
export type WorkItemMenuStatus = {
  readonly move: WorkMoveTargets;
  /** Its transitions are being read. */
  readonly loading: boolean;
  readonly onOpen?: (() => void) | undefined;
  readonly onMove: (key: string) => void;
} | null;

/**
 * Where an item's menu opens: the pointer, the row's corner from the keyboard, or under the "⋯"
 * button it was opened from, which takes focus back once it closes.
 */
interface MenuPoint {
  readonly x: number;
  readonly y: number;
  readonly from?: HTMLElement;
}

/**
 * Opens an item's menu from the pointer, Shift+F10, the context-menu key or its "⋯" button. Events
 * from its own popups, which React passes up through the row, are left alone.
 */
export function useWorkItemMenuOpener() {
  const [point, setPoint] = useState<MenuPoint | null>(null);
  const onContextMenu = (event: MouseEvent<HTMLElement>) => {
    if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
    event.preventDefault();
    setPoint({ x: event.clientX, y: event.clientY });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
    openContextMenuFromKeyboard(event);
  };
  const openFrom = (button: HTMLElement) => {
    const rect = button.getBoundingClientRect();
    setPoint({ x: rect.left, y: rect.bottom, from: button });
  };
  return { point, close: () => setPoint(null), onContextMenu, onKeyDown, openFrom };
}

/** The assignee choices a right-click menu offers; the rest are found in the assignee picker. */
const MENU_PEOPLE = 5;

/**
 * An item's menu, the same from a right-click and its "⋯" button: Priority, Assignee and Status,
 * each where the item can change it, and Rename, then the screen's own actions. Priority is the
 * panel's own menu; Assignee lists Me, Unassigned and a few people, and Find a person opens the
 * row's assignee picker.
 */
export function WorkItemMenu({
  point,
  onClose,
  returnFocus,
  item,
  priority,
  assignee,
  status,
  onRename,
  extra,
}: {
  point: MenuPoint | null;
  onClose: () => void;
  /** Where focus goes once the menu closes, unless it closed for Rename. */
  returnFocus: () => HTMLElement | null;
  item: WorkItemSummary;
  priority: {
    readonly priorities: ReadonlyArray<WorkPriorityOption> | null;
    readonly update: (patch: Omit<WorkItemPatch, "ref">, shown: WorkQuickShown) => void;
  } | null;
  assignee: {
    readonly assignToMe: boolean;
    readonly suggestions: () => ReadonlyArray<WorkPerson>;
    readonly update: (patch: Omit<WorkItemPatch, "ref">, shown: WorkQuickShown) => void;
    readonly find: () => void;
  } | null;
  status: WorkItemMenuStatus;
  onRename: (() => void) | null;
  /** The screen's own actions, last: menu items, drawn only while the menu is open. */
  extra?: (() => ReactNode) | null | undefined;
}) {
  const gt = useGT();
  // Rename and Find a person take focus themselves once the menu closes.
  const handedOff = useRef(false);
  const open = point !== null;
  const fields = priority !== null || assignee !== null || status !== null || onRename !== null;
  if (!fields && extra == null) return null;
  const anchor = point ?? { x: 0, y: 0 };
  const people = assignee === null ? [] : assignee.suggestions();
  const others = people.filter((person) => person.id !== item.assignee?.id).slice(0, MENU_PEOPLE);
  return (
    <Menu
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <MenuPopup
        align="start"
        side="bottom"
        sideOffset={0}
        anchor={{
          getBoundingClientRect: () =>
            DOMRect.fromRect({ x: anchor.x, y: anchor.y, width: 0, height: 0 }),
        }}
        finalFocus={() => {
          if (!handedOff.current) return anchor.from ?? returnFocus() ?? true;
          handedOff.current = false;
          return false;
        }}
        aria-label={gt`Actions for ${{ key: item.key }}`}
      >
        {priority === null ? null : (
          <MenuSub>
            <MenuSubTrigger>
              <T context="work item priority field">Priority</T>
            </MenuSubTrigger>
            <MenuSubPopup>
              <WorkPriorityItems
                item={item}
                priorities={priority.priorities}
                update={async (patch, shown) => {
                  priority.update(patch, shown);
                  return { _tag: "success", value: null };
                }}
              />
            </MenuSubPopup>
          </MenuSub>
        )}
        {assignee === null ? null : (
          <MenuSub>
            <MenuSubTrigger>
              <T context="work item assignee field">Assignee</T>
            </MenuSubTrigger>
            <MenuSubPopup>
              {assignee.assignToMe ? (
                <MenuItem
                  onClick={() =>
                    assignee.update({ assignToMe: true }, { assignee: { id: "me", label: gt`Me` } })
                  }
                >
                  {gt`Me`}
                </MenuItem>
              ) : null}
              <MenuItem
                disabled={item.assignee === null}
                onClick={() => assignee.update({ assignee: null }, { assignee: null })}
              >
                {gt`Unassigned`}
              </MenuItem>
              {others.length === 0 ? null : <MenuSeparator />}
              {others.map((person) => (
                <MenuItem
                  key={person.id}
                  onClick={() => assignee.update({ assignee: person.id }, { assignee: person })}
                >
                  {person.label}
                </MenuItem>
              ))}
              <MenuSeparator />
              <MenuItem
                onClick={() => {
                  handedOff.current = true;
                  assignee.find();
                }}
              >
                <T>Find a person…</T>
              </MenuItem>
            </MenuSubPopup>
          </MenuSub>
        )}
        {status === null ? null : (
          <MenuSub
            onOpenChange={(next) => {
              if (next) status.onOpen?.();
            }}
          >
            <MenuSubTrigger disabled={status.move.targets.length === 0}>
              <T context="work item status field">Status</T>
            </MenuSubTrigger>
            <MenuSubPopup>
              <WorkMoveMenuItems
                current={status.move.current}
                targets={status.move.targets}
                rows={workMoveRows(status.move)}
                loading={status.loading}
                onMove={status.onMove}
              />
            </MenuSubPopup>
          </MenuSub>
        )}
        {onRename === null ? null : (
          <>
            {priority === null && assignee === null && status === null ? null : <MenuSeparator />}
            <MenuItem
              onClick={() => {
                handedOff.current = true;
                onRename();
              }}
            >
              <T context="verb: edit the work item's title">Rename</T>
            </MenuItem>
          </>
        )}
        {extra == null || !open ? null : (
          <>
            {fields ? <MenuSeparator /> : null}
            {extra()}
          </>
        )}
      </MenuPopup>
    </Menu>
  );
}

/**
 * The title, edited in place: Enter and leaving the field save it, Escape keeps the old one. An
 * empty or unchanged title saves nothing.
 */
export function WorkTitleEditor({
  title,
  label,
  onSave,
  onDone,
}: {
  title: string;
  label: string;
  onSave: (title: string) => void;
  /** The edit ended; the caller shows the title again, and focuses it after a key ended it. */
  onDone: (ended: { readonly byKey: boolean }) => void;
}) {
  const [draft, setDraft] = useState(title);
  const ended = useRef(false);
  const end = (save: boolean, byKey: boolean) => {
    if (ended.current) return;
    ended.current = true;
    const next = draft.trim();
    if (save && next.length > 0 && next !== title) onSave(next);
    onDone({ byKey });
  };
  return (
    <Input
      aria-label={label}
      value={draft}
      size="sm"
      autoFocus
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => setDraft(event.target.value)}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Enter" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          end(true, true);
        }
        if (consumeEditEscape(event)) end(false, true);
      }}
      onBlur={() => end(true, false)}
    />
  );
}

/**
 * How long a held title click waits for a second: the default double-click time on Windows and
 * macOS, since a page cannot read the system's own.
 */
export const WORK_DOUBLE_CLICK_MS = 500;

/**
 * The renamable title a pointer last clicked, so a second click renames only the title it follows.
 * `timer` is that click's held open; it is null where the item opened at once, or once a held
 * click's second press has come and only its click is awaited.
 */
let lastClick: { readonly owner: string; readonly timer: number | null } | null = null;

const forgetLastClick = () => {
  if (lastClick?.timer != null) window.clearTimeout(lastClick.timer);
  lastClick = null;
};

/** Whether a key on an item's focused row or card starts renaming it. */
export const workRenameKey = (event: KeyboardEvent, enter: boolean): boolean =>
  !event.altKey &&
  !event.ctrlKey &&
  !event.metaKey &&
  !event.shiftKey &&
  (event.key === "F2" || (enter && event.key === "Enter"));

/**
 * One row's or card's edits: its meta's priority and assignee, its title in place, and its
 * right-click menu, each only where the source can write the field and this connection may write.
 * `focusTarget` is the control that opens the item, which takes focus back after a menu or a
 * rename ended from the keyboard.
 */
export function useWorkItemQuickEdit({
  environmentId,
  source,
  item,
  canWrite,
  priorities,
  suggestions,
  update,
  focusTarget,
  status,
  labelCounts,
  holdOpen,
  menuItems,
}: {
  environmentId: EnvironmentId;
  /** Null while the item's source is unread: nothing of it is changed then. */
  source: WorkSource | null;
  item: WorkItemSummary;
  canWrite: boolean;
  priorities: ReadonlyArray<WorkPriorityOption> | null;
  /** Read only while a picker or the menu is open. */
  suggestions: () => ReadonlyArray<WorkPerson>;
  update: WorkQuickUpdate;
  focusTarget: () => HTMLElement | null;
  /** The right-click menu's Status, read only while it is open. */
  status: (() => WorkItemMenuStatus) | null;
  /** The labels the label picker offers with their counts, read only while it is open. */
  labelCounts?: (() => ReadonlyMap<string, number>) | undefined;
  /** Read at a title's click: whether opening the item would hide or move the title. */
  holdOpen: () => boolean;
  /** The screen's own actions, last in the item's menu, drawn only while it is open. */
  menuItems?: (() => ReactNode) | null | undefined;
}) {
  const gt = useGT();
  const [renaming, setRenaming] = useState(false);
  const [finding, setFinding] = useState(false);
  const menu = useWorkItemMenuOpener();
  const writable = canWrite && item.invalid === null;
  const can = (field: WorkItemField) =>
    writable && source !== null && source.capabilities.fields.includes(field);
  const write = (patch: Omit<WorkItemPatch, "ref">, shown: WorkQuickShown) =>
    update(environmentId, item, patch, shown);
  const assignee =
    can("assignee") && source !== null
      ? {
          searchable: source.capabilities.people,
          assignToMe: source.capabilities.assignToMe === true,
        }
      : null;
  const metaEdit: WorkRowMetaEdit | null =
    can("priority") || assignee !== null || can("labels")
      ? {
          environmentId,
          item,
          priority: can("priority"),
          assignee:
            assignee === null
              ? null
              : {
                  ...assignee,
                  suggestions: finding || menu.point !== null ? suggestions() : NO_PEOPLE,
                  open: finding,
                  onOpenChange: setFinding,
                },
          labels: can("labels") ? { carried: labelCounts ?? noLabelCounts } : null,
          update: write,
        }
      : null;
  const shownStatus = status !== null && menu.point !== null ? status() : null;
  const menuOffered = metaEdit !== null || can("title") || status !== null || menuItems != null;
  const startRename = can("title") ? () => setRenaming(true) : null;
  const owner = useId();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drops this title's held open on unmount
  useEffect(
    () => () => {
      if (lastClick?.owner === owner) forgetLastClick();
    },
    [owner],
  );
  const titleEditor = renaming ? (
    <WorkTitleEditor
      title={item.title}
      label={gt`Title of ${{ key: item.key }}`}
      onSave={(title) => void write({ title, expectedRevision: item.revision }, { title })}
      onDone={({ byKey }) => {
        flushSync(() => setRenaming(false));
        if (byKey) focusTarget()?.focus();
      }}
    />
  ) : null;
  return {
    metaEdit,
    /** The item's status mark: where the status can be set here, it opens the statuses. */
    statusControl: (mark: ReactNode, name: string): ReactNode =>
      status === null || !writable ? (
        <Tooltip>
          <TooltipTrigger render={<span className="pointer-events-auto flex" />}>
            {mark}
            <span className="sr-only">{name}</span>
          </TooltipTrigger>
          <TooltipPopup>{name}</TooltipPopup>
        </Tooltip>
      ) : (
        <WorkRowStatusMenu status={status} label={gt`Status: ${{ status: name }}`} name={name}>
          {mark}
        </WorkRowStatusMenu>
      ),
    renaming,
    startRename,
    titleEditor,
    /**
     * The title's click: it opens the item, and where the title can be renamed a second click on
     * it renames. Where opening would hide or move the title, a pointer click waits out a
     * double-click first, so the rename field is not taken away with it. The browser counts quick
     * clicks across titles too, so a second click renames only the title it follows.
     */
    select:
      (open: () => void) =>
      (event?: MouseEvent<HTMLElement>): void => {
        const clicks = event?.detail ?? 0;
        const second = lastClick?.owner === owner;
        forgetLastClick();
        if (startRename === null || clicks === 0) return open();
        if (clicks > 1 && second) return startRename();
        if (!holdOpen()) {
          lastClick = { owner, timer: null };
          return open();
        }
        lastClick = {
          owner,
          timer: window.setTimeout(() => {
            lastClick = null;
            open();
          }, WORK_DOUBLE_CLICK_MS),
        };
      },
    /** The title's press: a double-click's second press keeps the held open from firing before its click. */
    press: (event: MouseEvent<HTMLElement>): void => {
      if (event.detail < 2 || lastClick?.owner !== owner || lastClick.timer === null) return;
      window.clearTimeout(lastClick.timer);
      lastClick = { owner, timer: null };
    },
    /** F2, and Enter where `enter`, rename the item from its focused opener; Shift+F10 opens the menu. */
    onKeyDown: (event: KeyboardEvent<HTMLElement>, enter: boolean) => {
      if (!menuOffered) return;
      if (startRename !== null && event.target === focusTarget() && workRenameKey(event, enter)) {
        event.preventDefault();
        startRename();
        return;
      }
      menu.onKeyDown(event);
    },
    onContextMenu: menuOffered ? menu.onContextMenu : undefined,
    /** The row's "⋯" button, which opens the same menu as a right-click. */
    menuButton: menuOffered ? (
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        aria-label={gt`More actions for ${{ label: item.key }}`}
        aria-haspopup="menu"
        aria-expanded={menu.point !== null}
        onClick={(event) => menu.openFrom(event.currentTarget)}
      >
        <EllipsisIcon />
      </Button>
    ) : null,
    menu: menuOffered ? (
      <WorkItemMenu
        point={menu.point}
        onClose={menu.close}
        returnFocus={focusTarget}
        item={item}
        priority={
          can("priority")
            ? { priorities, update: (patch, shown) => void write(patch, shown) }
            : null
        }
        assignee={
          assignee === null
            ? null
            : {
                assignToMe: assignee.assignToMe,
                suggestions,
                update: (patch, shown) => void write(patch, shown),
                find: () => setFinding(true),
              }
        }
        status={shownStatus}
        onRename={startRename}
        extra={menuItems}
      />
    ) : null,
  };
}

const NO_PEOPLE: ReadonlyArray<WorkPerson> = [];
const NO_LABEL_COUNTS: ReadonlyMap<string, number> = new Map();
const noLabelCounts = () => NO_LABEL_COUNTS;

/**
 * A row's status mark as the menu of the statuses the item can move to, the same rows as its
 * right-click menu's Status. The statuses are read only while it is open.
 */
function WorkRowStatusMenu({
  status,
  label,
  name,
  children,
}: {
  status: () => WorkItemMenuStatus;
  label: string;
  name: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const shown = open ? status() : null;
  return (
    <Menu
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) status()?.onOpen?.();
      }}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={
                <button
                  type="button"
                  data-row-control="status"
                  aria-label={label}
                  className="-m-1 flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-sm outline-none transition-colors hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-popup-open:bg-foreground/10"
                />
              }
            />
          }
        >
          {children}
        </TooltipTrigger>
        <TooltipPopup>{name}</TooltipPopup>
      </Tooltip>
      <MenuPopup align="start">
        {shown === null ? null : (
          <WorkMoveMenuItems
            current={shown.move.current}
            targets={shown.move.targets}
            rows={workMoveRows(shown.move)}
            loading={shown.loading}
            onMove={shown.onMove}
          />
        )}
      </MenuPopup>
    </Menu>
  );
}

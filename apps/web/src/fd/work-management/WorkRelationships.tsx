import {
  workItemStatus,
  workWriteOutcome,
  type WorkWriteOutcome,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  WorkItemDetail as WorkItemDetailValue,
  WorkItemId,
  WorkItemRef,
  WorkItemSummary,
  WorkWorkflowStatus,
} from "@t3tools/contracts/fd/work-management";
import { PlusIcon, XIcon } from "lucide-react";
import { T, useGT, useMessages } from "gt-react";
import { type ReactNode, useEffect, useState } from "react";

import { Button } from "../../components/ui/button";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import { STATUS_LABELS, WorkStatusBadge, WorkStatusMark } from "./shared";
import { workCommands, workEnvironment } from "./state";
import { WORK_SEARCH_DEBOUNCE_MS } from "./useWorkSearchInput";
import { WorkPanelSection } from "./WorkPanelSection";
import { WorkSearchPicker } from "./WorkSearchPicker";

/** A link the panel adds and removes. Blocking is written as the other item's blocked-by. */
export type WorkLinkKind = "parent" | "blockedBy" | "blocking";

interface Links {
  readonly parent: WorkItemId | null;
  readonly blockedBy: ReadonlyArray<WorkItemId>;
  readonly blocking: ReadonlyArray<WorkItemId>;
}

const linkedIds = (links: Links, kind: WorkLinkKind): ReadonlyArray<WorkItemId> =>
  kind === "parent" ? (links.parent === null ? [] : [links.parent]) : links[kind];

/**
 * The item's Relationships: Parent, Blocked by and Blocking as chips, each removable where it can
 * be written, and an Add link picker that searches the source. `startOpen` opens the picker as the
 * section mounts, for an add button outside it; `onEmptyClose` hides a section left empty.
 */
export function WorkRelationships({
  environmentId,
  item,
  kinds,
  workflow,
  startOpen,
  onEmptyClose,
  onOpenItem,
  onRefresh,
  parentLink,
}: {
  environmentId: EnvironmentId;
  item: WorkItemDetailValue;
  /** The links the source and account can write; the rest show read-only. */
  kinds: ReadonlyArray<WorkLinkKind>;
  workflow: ReadonlyArray<WorkWorkflowStatus>;
  startOpen: boolean;
  onEmptyClose: () => void;
  onOpenItem: ((ref: WorkItemRef) => void) | undefined;
  onRefresh: () => void;
  /** The parent's key and title, where the read gave them. */
  parentLink: ReactNode;
}) {
  const gt = useGT();
  const updateItem = useAtomCommand(workCommands.updateItem);
  const readDetail = useAtomQueryRunner(workEnvironment.detail, {
    refresh: true,
    reportFailure: false,
  });
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<{ kind: WorkLinkKind; message: string } | null>(null);
  // What the last write left, until the item read again catches up with it: links added in a row
  // build on each other instead of failing as stale.
  const [written, setWritten] = useState<
    (Links & { readonly from: string; readonly revision: string }) | null
  >(null);
  const current = written !== null && written.from === item.revision ? written : null;
  const links: Links = current ?? item;
  const revision = current?.revision ?? item.revision;
  const writable = (kind: WorkLinkKind) => kinds.includes(kind);

  const failed = (kind: WorkLinkKind, key: string, outcome: WorkWriteOutcome<unknown>) => {
    if (outcome._tag === "success" || outcome._tag === "candidates") return false;
    if (outcome._tag === "stale") {
      setFailure({
        kind,
        message: gt`${{ key }} changed since it was loaded. It has been reloaded; try again.`,
      });
      onRefresh();
    } else setFailure({ kind, message: outcome.message });
    return true;
  };

  const writeOwn = async (
    kind: "parent" | "blockedBy",
    patch: { parent: WorkItemId | null } | { blockedBy: Array<WorkItemId> },
  ) => {
    const outcome = workWriteOutcome(
      await updateItem({
        environmentId,
        input: { ref: item.ref, ...patch, expectedRevision: revision },
      }),
    );
    if (failed(kind, item.key, outcome) || outcome._tag !== "success") return;
    const after = outcome.value as WorkItemSummary;
    setWritten({
      from: item.revision,
      revision: after.revision,
      parent: after.parent,
      blockedBy: after.blockedBy,
      blocking: links.blocking,
    });
  };

  /** Adds or removes this item among `other`'s blockers, guarded by the revision just read. */
  const writeBlocking = async (other: WorkItemId, add: boolean, key: string) => {
    const read = await readDetail({
      environmentId,
      input: { ref: { sourceId: item.ref.sourceId, itemId: other } },
    });
    const loaded = workWriteOutcome(read);
    if (failed("blocking", key, loaded) || loaded._tag !== "success") return;
    const target = loaded.value;
    if (!target.capabilities.fields.includes("blockedBy")) {
      setFailure({ kind: "blocking", message: gt`The blockers of ${{ key }} cannot be changed.` });
      return;
    }
    const blockedBy = add
      ? [...target.blockedBy.filter((id) => id !== item.ref.itemId), item.ref.itemId]
      : target.blockedBy.filter((id) => id !== item.ref.itemId);
    const outcome = workWriteOutcome(
      await updateItem({
        environmentId,
        input: { ref: target.ref, blockedBy, expectedRevision: target.revision },
      }),
    );
    if (failed("blocking", key, outcome)) return;
    setWritten({
      from: item.revision,
      revision,
      parent: links.parent,
      blockedBy: links.blockedBy,
      blocking: add
        ? [...links.blocking.filter((id) => id !== other), other]
        : links.blocking.filter((id) => id !== other),
    });
    onRefresh();
  };

  const change = async (kind: WorkLinkKind, other: WorkItemId, add: boolean, key: string) => {
    if (pending || !writable(kind)) return;
    setPending(true);
    setFailure(null);
    if (kind === "parent") await writeOwn("parent", { parent: add ? other : null });
    else if (kind === "blockedBy") {
      const rest = links.blockedBy.filter((id) => id !== other);
      await writeOwn("blockedBy", { blockedBy: add ? [...rest, other] : rest });
    } else await writeBlocking(other, add, key);
    setPending(false);
  };

  const keyOf = (itemId: WorkItemId) =>
    item.related?.find((entry) => entry.itemId === itemId)?.key ?? itemId;
  const chips = (kind: WorkLinkKind) => (
    <WorkRelatedChips
      item={item}
      ids={linkedIds(links, kind)}
      workflow={workflow}
      onOpenItem={onOpenItem}
      removeLabel={
        writable(kind)
          ? (key) =>
              kind === "parent"
                ? gt`Remove parent ${{ key }}`
                : kind === "blockedBy"
                  ? gt`Remove blocker ${{ key }}`
                  : gt`Remove ${{ key }} from blocked items`
          : undefined
      }
      disabled={pending}
      onRemove={(itemId) => void change(kind, itemId, false, keyOf(itemId))}
    />
  );
  const failureOf = (kind: WorkLinkKind) =>
    failure?.kind === kind ? (
      <p role="alert" className="pl-22 text-destructive text-xs">
        {failure.message}
      </p>
    ) : null;
  // The parent's summary describes the item's own parent, not one written since.
  const parentSummary = links.parent === item.parent ? item.parentSummary : undefined;

  return (
    <WorkPanelSection
      className="space-y-1 text-sm"
      title={<T>Relationships</T>}
      label={gt`Relationships`}
      actions={
        kinds.length > 0 ? (
          <WorkAddLinkPicker
            environmentId={environmentId}
            item={item}
            links={links}
            kinds={kinds}
            workflow={workflow}
            pending={pending}
            startOpen={startOpen}
            onClose={() => {
              if (
                links.parent === null &&
                links.blockedBy.length === 0 &&
                links.blocking.length === 0 &&
                item.children.length === 0
              )
                onEmptyClose();
            }}
            onPick={(kind, picked) => void change(kind, picked.ref.itemId, true, picked.key)}
          />
        ) : undefined
      }
    >
      {links.parent === null ? null : (
        <WorkRelationRow label={kindLabel(gt, "parent")}>
          {parentSummary ? (
            <span className="group/chip flex min-w-0 items-center gap-1">
              {parentLink}
              {writable("parent") ? (
                <RemoveLink
                  label={gt`Remove parent ${{ key: parentSummary.key }}`}
                  disabled={pending}
                  onRemove={() => void change("parent", links.parent!, false, parentSummary.key)}
                />
              ) : null}
            </span>
          ) : (
            chips("parent")
          )}
        </WorkRelationRow>
      )}
      {failureOf("parent")}
      {links.blockedBy.length === 0 ? null : (
        <WorkRelationRow label={kindLabel(gt, "blockedBy")}>{chips("blockedBy")}</WorkRelationRow>
      )}
      {failureOf("blockedBy")}
      {links.blocking.length === 0 ? null : (
        <WorkRelationRow label={kindLabel(gt, "blocking")}>{chips("blocking")}</WorkRelationRow>
      )}
      {failureOf("blocking")}
      {item.children.length === 0 ? null : (
        <p className="text-muted-foreground text-xs">
          {gt({ context: "work items whose parent is this one" })`Sub-items`}
        </p>
      )}
      {item.children.map((child) => (
        <p key={child.itemId}>
          {onOpenItem ? (
            <button
              type="button"
              className="rounded-sm text-left hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={() => onOpenItem({ sourceId: item.ref.sourceId, itemId: child.itemId })}
            >
              {child.key} {child.title}
            </button>
          ) : (
            <>
              {child.key} {child.title}
            </>
          )}{" "}
          <WorkStatusBadge status={child.status} />
        </p>
      ))}
    </WorkPanelSection>
  );
}

const kindLabel = (gt: ReturnType<typeof useGT>, kind: WorkLinkKind) =>
  kind === "parent"
    ? gt({ context: "parent work item field" })`Parent`
    : kind === "blockedBy"
      ? gt({ context: "work items blocking this one" })`Blocked by`
      : gt({ context: "work items this one blocks" })`Blocking`;

/**
 * Add link: choose the kind, then search the item's source by key or title. A pick saves at once
 * and the picker stays open for the next. The item itself and items already linked that way are
 * not offered; a parent picked replaces the one there.
 */
function WorkAddLinkPicker({
  environmentId,
  item,
  links,
  kinds,
  workflow,
  pending,
  startOpen,
  onClose,
  onPick,
}: {
  environmentId: EnvironmentId;
  item: WorkItemDetailValue;
  links: Links;
  kinds: ReadonlyArray<WorkLinkKind>;
  workflow: ReadonlyArray<WorkWorkflowStatus>;
  pending: boolean;
  startOpen: boolean;
  onClose: () => void;
  onPick: (kind: WorkLinkKind, item: WorkItemSummary) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [open, setOpen] = useState(startOpen);
  const [chosen, setKind] = useState<WorkLinkKind>(
    kinds.includes("blockedBy") ? "blockedBy" : kinds[0]!,
  );
  const kind = kinds.includes(chosen) ? chosen : kinds[0]!;
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- debounce timer for the search query
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(search.trim()), WORK_SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [search]);

  const list = useEnvironmentQuery(
    open
      ? workEnvironment.list({
          environmentId,
          input: {
            sourceId: item.ref.sourceId,
            limit: 30,
            ...(debounced.length === 0 ? {} : { search: debounced }),
          },
        })
      : null,
  );
  const excluded = new Set<string>([item.ref.itemId, ...linkedIds(links, kind)]);
  const rows = (list.data?.items ?? [])
    .filter((found) => !excluded.has(found.ref.itemId))
    .map((found) => ({
      key: found.ref.itemId,
      label: found.title,
      disabled: pending,
      lead: (
        <>
          <WorkStatusMark
            status={workItemStatus(found)}
            workflow={workflow}
            label={found.nativeStatus?.name ?? messages(STATUS_LABELS[found.status])}
          />
          <span className="shrink-0 font-mono text-muted-foreground text-xs">{found.key}</span>
        </>
      ),
      found,
    }));
  const close = () => {
    setOpen(false);
    setSearch("");
    onClose();
  };

  return (
    <WorkSearchPicker
      trigger={<Button size="xs" variant="ghost" />}
      triggerLabel={gt`Add link`}
      triggerContent={
        <>
          <PlusIcon />
          {gt`Add link`}
        </>
      }
      open={open}
      onOpenChange={(next) => (next ? setOpen(true) : close())}
      stayOpen
      above={
        <div
          role="radiogroup"
          aria-label={gt`Link kind`}
          className="flex gap-1 border-b px-2 py-1.5"
        >
          {kinds.map((option) => (
            <Button
              key={option}
              size="xs"
              variant={option === kind ? "secondary" : "ghost"}
              role="radio"
              aria-checked={option === kind}
              onClick={() => setKind(option)}
            >
              {kindLabel(gt, option)}
            </Button>
          ))}
        </div>
      }
      rows={rows}
      query={search}
      onQueryChange={setSearch}
      onPick={(row) => onPick(kind, row.found)}
      inputLabel={gt`Find an item by key or title`}
      placeholder={gt`Key or title`}
      empty={list.data ? gt`No item matches.` : gt`Loading items…`}
      status={list.error ? <p className="text-destructive text-xs">{list.error}</p> : undefined}
    />
  );
}

function WorkRelationRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <span className="w-20 shrink-0 text-muted-foreground text-xs">{label}</span>
      {children}
    </div>
  );
}

/** Shown on hover and on keyboard focus; its label names the item it unlinks. */
function RemoveLink({
  label,
  disabled,
  onRemove,
}: {
  label: string;
  disabled: boolean;
  onRemove: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      className="inline-flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-50 pointer-fine:opacity-0 pointer-fine:group-hover/chip:opacity-100 pointer-fine:focus-visible:opacity-100"
      onClick={onRemove}
    >
      <XIcon aria-hidden className="size-3" />
    </button>
  );
}

/**
 * Related items by key, each with its status where the read gave one, opening in Work on click.
 * The keys are of the item's own source, as `blockedBy` and `blocking` name them. With
 * `removeLabel`, each chip has a control that removes that one link.
 */
function WorkRelatedChips({
  item,
  ids,
  workflow,
  onOpenItem,
  removeLabel,
  disabled = false,
  onRemove,
}: {
  item: WorkItemDetailValue;
  ids: ReadonlyArray<WorkItemRef["itemId"]>;
  workflow: ReadonlyArray<WorkWorkflowStatus>;
  onOpenItem: ((ref: WorkItemRef) => void) | undefined;
  removeLabel?: ((key: string) => string) | undefined;
  disabled?: boolean;
  onRemove?: (itemId: WorkItemId) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const related = new Map((item.related ?? []).map((entry) => [entry.itemId, entry]));
  const chipClass =
    "inline-flex min-w-0 items-center gap-1 rounded-sm border px-1.5 py-0.5 font-mono text-xs";
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1">
      {ids.map((itemId) => {
        const entry = related.get(itemId);
        const key = entry?.key ?? itemId;
        const status =
          entry === undefined
            ? undefined
            : {
                status: entry.status,
                ...(entry.statusName === undefined ? {} : { name: entry.statusName }),
              };
        const statusName =
          entry === undefined
            ? undefined
            : (entry.statusName ?? messages(STATUS_LABELS[entry.status]));
        const content = (
          <>
            {status === undefined ? null : (
              <WorkStatusMark status={status} workflow={workflow} label={statusName} />
            )}
            {key}
          </>
        );
        // The chip's own name carries the status for assistive tech; the mark names it on hover.
        const name =
          statusName === undefined
            ? key
            : gt({ context: "related work item key and its status" })`${{ key }}, ${{
                status: statusName,
              }}`;
        const chip = onOpenItem ? (
          <button
            type="button"
            aria-label={name}
            className={`${chipClass} hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring`}
            onClick={() => onOpenItem({ sourceId: item.ref.sourceId, itemId })}
          >
            {content}
          </button>
        ) : (
          <span className={chipClass}>{content}</span>
        );
        return removeLabel === undefined ? (
          <span key={itemId} className="inline-flex min-w-0">
            {chip}
          </span>
        ) : (
          <span key={itemId} className="group/chip inline-flex min-w-0 items-center gap-0.5">
            {chip}
            <RemoveLink
              label={removeLabel(key)}
              disabled={disabled}
              onRemove={() => onRemove?.(itemId)}
            />
          </span>
        );
      })}
    </span>
  );
}

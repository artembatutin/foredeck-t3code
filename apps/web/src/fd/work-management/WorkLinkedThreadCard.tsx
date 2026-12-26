import { threadChipCopyTarget } from "@t3tools/client-runtime/thread-reference";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { EllipsisIcon, LinkIcon, MessageSquareIcon, UnlinkIcon } from "lucide-react";
import { T, useGT, useMessages } from "gt-react";
import { type ReactNode, useState } from "react";

import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { configuredHostedAppUrl } from "../../hostedPairing";
import { copyThreadReference } from "../../lib/copyThreadReference";
import { FdCard } from "../list-rows";
import { menuPointRect } from "../menu-point";

interface LinkedThread {
  readonly threadRef: ScopedThreadRef;
  /** The thread's own title, which a copied link carries. */
  readonly title: string;
  readonly onOpen: () => void;
  /** Null where the thread cannot be unlinked here; undefined while the owner cannot write. */
  readonly onUnlink: (() => void) | null | undefined;
}

/** A linked thread's "⋯" menu; `held` lets its owner open it elsewhere too. */
export function LinkedThreadMenu({
  threadRef,
  title,
  onOpen,
  onUnlink,
  held = {},
}: LinkedThread & {
  readonly held?: {
    readonly open?: boolean;
    readonly onOpenChange?: (open: boolean) => void;
    readonly anchor?: { readonly getBoundingClientRect: () => DOMRect } | undefined;
  };
}) {
  const { anchor, ...state } = held;
  const gt = useGT();
  const messages = useMessages();
  return (
    <Menu {...state}>
      <MenuTrigger
        render={<Button size="icon-xs" variant="ghost" aria-label={gt`Actions for ${{ title }}`} />}
      >
        <EllipsisIcon />
      </MenuTrigger>
      <MenuPopup anchor={anchor} align={anchor === undefined ? "end" : "start"}>
        <MenuItem onClick={onOpen}>
          <MessageSquareIcon />
          <T context="verb, open a thread">Open</T>
        </MenuItem>
        <MenuItem
          onClick={() =>
            void copyThreadReference(
              threadChipCopyTarget(threadRef, title, configuredHostedAppUrl(), messages),
            )
          }
        >
          <LinkIcon />
          <T>Copy link</T>
        </MenuItem>
        {onUnlink === null ? null : (
          <MenuItem disabled={onUnlink === undefined} onClick={onUnlink}>
            <UnlinkIcon />
            <T>Unlink</T>
          </MenuItem>
        )}
      </MenuPopup>
    </Menu>
  );
}

/**
 * A thread linked to an item: its top line, the prompts under it, and one menu (Open, Copy link,
 * Unlink) from its "⋯" button or a right-click.
 */
export function WorkLinkedThreadCard({
  threadRef,
  title,
  line,
  children,
  onOpen,
  onUnlink,
}: LinkedThread & {
  readonly line: ReactNode;
  readonly children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null);
  const anchor = point === null ? undefined : { getBoundingClientRect: () => menuPointRect(point) };
  return (
    <FdCard
      onContextMenu={(event) => {
        event.preventDefault();
        setPoint({ x: event.clientX, y: event.clientY });
        setOpen(true);
      }}
    >
      <div className="flex items-center gap-2">
        {line}
        <LinkedThreadMenu
          threadRef={threadRef}
          title={title}
          onOpen={onOpen}
          onUnlink={onUnlink}
          held={{
            open,
            onOpenChange: (next) => {
              setOpen(next);
              if (!next) setPoint(null);
            },
            anchor,
          }}
        />
      </div>
      {children}
    </FdCard>
  );
}

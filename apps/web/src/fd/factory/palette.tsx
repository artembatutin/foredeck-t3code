import { msg } from "gt-react";
import type { WorkSourceKind } from "@t3tools/contracts/fd/work-management";
import { FactoryIcon, PauseIcon, PlayIcon, XIcon } from "lucide-react";

import type { CommandPaletteActionItem } from "../../components/CommandPalette.logic";
import { ITEM_ICON_CLASS } from "../../components/CommandPalette.logic";
import { m, type MessageResolver } from "../../i18n/messages";
import {
  type FactoryDeliverInput,
  type FactoryDeliverTarget,
  type FactoryDeliveryKind,
  factoryDeliverable,
  factoryParentDeliverable,
  type FactoryStartFailure,
  factoryStartRefusalText,
} from "./deliver";

/** The item the Work page's detail shows, as its Factory section reports it. */
export interface FactoryOpenItem extends FactoryDeliverTarget {
  readonly key: string;
  /** The item's source; Deliver as parent is offered only for a Markdown one. */
  readonly kind?: WorkSourceKind | undefined;
  /** Opens Work's Start dialog for the item, whose Factory block sets up a refused start. */
  readonly openStart?: (() => void) | undefined;
  /** Present only while the item's delivery offers the control; run like the section's buttons. */
  readonly resume?: (() => void) | undefined;
  readonly stop?: (() => void) | undefined;
  /** Opens the section's cancel confirmation; the palette never cancels without it. */
  readonly cancel?: (() => void) | undefined;
}

/** Open Factory, offered only while some environment advertises Factory. */
export function factoryOpenPaletteAction(
  input: {
    readonly supported: boolean;
    readonly open: () => Promise<void>;
  },
  resolve: MessageResolver = m,
): ReadonlyArray<CommandPaletteActionItem> {
  if (!input.supported) return [];
  return [
    {
      kind: "action",
      value: "action:factory",
      searchTerms: ["factory", "deliveries", "pipeline", "needs you", "blocked", "waiting"],
      title: resolve(msg("Open Factory")),
      icon: <FactoryIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "factory.open",
      run: input.open,
    },
  ];
}

/** Resume, Stop and Cancel for the open item's delivery, each offered while the item reports it. */
export function factoryDeliveryPaletteActions(
  openItem: FactoryOpenItem | null,
  resolve: MessageResolver = m,
): ReadonlyArray<CommandPaletteActionItem> {
  if (openItem === null) return [];
  const { key, resume, stop, cancel } = openItem;
  const actions: Array<CommandPaletteActionItem> = [];
  if (resume !== undefined) {
    actions.push({
      kind: "action",
      value: "action:factory-resume",
      searchTerms: ["resume", "continue", "delivery", "factory", key],
      title: resolve(msg("Resume delivery")),
      description: key,
      icon: <PlayIcon className={ITEM_ICON_CLASS} />,
      run: async () => resume(),
    });
  }
  if (stop !== undefined) {
    actions.push({
      kind: "action",
      value: "action:factory-stop",
      searchTerms: ["stop", "pause", "delivery", "factory", key],
      title: resolve(msg("Stop delivery after this stage")),
      description: key,
      icon: <PauseIcon className={ITEM_ICON_CLASS} />,
      run: async () => stop(),
    });
  }
  if (cancel !== undefined) {
    actions.push({
      kind: "action",
      value: "action:factory-cancel",
      searchTerms: ["cancel", "abort", "end", "delivery", "factory", key],
      title: resolve(msg("Cancel delivery")),
      description: key,
      icon: <XIcon className={ITEM_ICON_CLASS} />,
      run: async () => cancel(),
    });
  }
  return actions;
}

/**
 * The palette's Factory actions: Deliver, and Deliver as parent where it plans, for the item open
 * in the Work page's detail when the shared Deliver rule allows it. A start refused for a missing
 * verify command or model opens the Start dialog to set it up; any other refusal is reported.
 */
export function factoryPaletteActions(
  input: {
    readonly openItem: FactoryOpenItem | null;
    /** What the Deliver rule reads of the open item's environment and project. */
    readonly destination: Omit<FactoryDeliverInput, "environmentId" | "itemRef">;
    readonly deliver: (
      target: FactoryDeliverTarget,
      kind: FactoryDeliveryKind,
    ) => Promise<FactoryStartFailure | null>;
    readonly report: (message: string) => void;
  },
  resolve: MessageResolver = m,
): ReadonlyArray<CommandPaletteActionItem> {
  const { openItem } = input;
  if (openItem === null) return [];
  const { environmentId, projectId, itemRef, key } = openItem;
  const destination = { ...input.destination, environmentId, itemRef };
  if (!factoryDeliverable(destination)) return [];
  const target = { environmentId, projectId, itemRef };
  const deliver = async (kind: FactoryDeliveryKind) => {
    const text = factoryStartRefusalText(await input.deliver(target, kind), openItem.openStart);
    if (text !== null) input.report(text);
  };

  return [
    {
      kind: "action",
      value: "action:factory-deliver",
      searchTerms: ["deliver", "factory", "work", "item", "pipeline", key],
      title: resolve(msg("Deliver work item")),
      description: key,
      icon: <FactoryIcon className={ITEM_ICON_CLASS} />,
      run: () => deliver("single"),
    },
    ...(factoryParentDeliverable(destination, openItem.kind)
      ? [
          {
            kind: "action" as const,
            value: "action:factory-deliver-parent",
            searchTerms: ["deliver", "factory", "parent", "plan", "children", "work", "item", key],
            title: resolve(msg("Deliver work item as parent")),
            description: key,
            icon: <FactoryIcon className={ITEM_ICON_CLASS} />,
            run: () => deliver("parent"),
          },
        ]
      : []),
  ];
}

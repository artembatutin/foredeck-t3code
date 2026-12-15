export {
  WorkRouteView,
  WorkItemRow,
  newWorkItemSearch,
  validateWorkSearch,
  workItemCloseGoesBack,
  type WorkRowMenuItems,
  type WorkRowSignal,
  type WorkRowState,
  type WorkSearch,
} from "./WorkRouteView";
export { workMoveTargets } from "./WorkMoveMenu";
export type { CreateWorkItemAction } from "./CreateWorkItemDialog";
export { WorkSourcesSettings } from "./WorkSourcesSettings";
export { LinkedWorkSection } from "./LinkedWorkSection";
export { ThreadWorkBadge, useThreadWorkLinked } from "./ThreadWorkBadge";
export { LinkWorkItemDialogHost } from "./LinkWorkItemDialog";
export { ThreadProposalCard } from "./ThreadProposalCard";
/** A proposed item beside its thread, in the right panel's proposal tab. */
export { ProposalItemPanel, proposalItemTabTitle } from "./ProposalItemPanel";
export { WorkSidebarItem } from "./WorkSidebarItem";
export { workPaletteActions } from "./commands";
/** The palette's Work items group: items of Work's projects matching the typed key or title. */
export { useWorkPaletteItems } from "./paletteItems";
export { type ProjectSettingsSection, useOpenProjectSettings } from "./projectSettingsLink";

/** Settings openers land on the open thread's project when it has one. */
export { settingsNavigationFor } from "./settingsProjectScope";

/** Change streams and read access other features follow to refresh what they show of Work. */
export { useReadableWorkEnvironments, useWorkReadable, workEnvironment } from "./state";

/** How Work draws an item's source and names its priority, for features listing Work items. */
export { WorkPriorityMark, WorkSourceGlyph } from "./shared";
export { workPriorityLabel } from "./WorkItemFields";

/** A label removal that offers Undo in Work's toasts, for features taking a label off an item. */
export { removeWorkLabel } from "./removeWorkLabel";
export { useWorkToasts } from "./useWorkToasts";

/**
 * An item's row as the Work list draws it, with its edits in place and its menu, for features
 * listing Work items the same way.
 */
export {
  useWorkItemListRow,
  WorkItemGlyph,
  type WorkItemRowEdit,
  WorkItemListRowView,
} from "./WorkItemListRow";
export { useWorkItemRowEdit, useWorkRowQuickEdits } from "./useWorkItemRowEdit";

/** Work's guarded writes and whether this session may send one, for features acting on an item. */
export { useWorkWritable, workCommands } from "./state";

/** Whether Factory runs a thread, so core surfaces withhold actions that would move its branch. */
export { useFactoryOwnsThread } from "./state";

/** The open item's panel and detail, for features that open an item beside their own rows. */
export { WorkItemPanel } from "./WorkItemPanel";
export { WorkItemDetail } from "./WorkItemDetail";
export { workLabelCounts } from "./labelChoices";

/** The item panel's section frame, for features that add a section to it. */
export { WorkPanelSection } from "./WorkPanelSection";

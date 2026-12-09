/**
 * The size rule Factory's guide checks an item against before an agent writes it. It is written
 * for this repository, whose deliveries Factory sizes.
 */
export const WORK_ITEM_SIZE_RULE =
  "An item changes one of server, web or mobile and asks for at most five behaviors; a contract or shared client model the others need is its own item, which they come after. Anything larger is split into items and ordered.";

/**
 * How a Break down splits any project's item, which may not be this repository. The Break down
 * prompt and the `work_propose_items` description carry this text.
 */
export const WORK_BREAKDOWN_RULE =
  "Propose the fewest items that can each be reviewed and shipped on their own. Tests, documentation and schema or configuration steps are acceptance criteria of the item they serve, never items of their own. A contract is its own item only when someone outside the team must approve it before code can start; otherwise it is part of the first item that needs it. An item changes one deployable component.";

import { FACTORY_NEEDS_OWNER_LABEL } from "@t3tools/contracts/fd/factory";

import { WORK_ITEM_SIZE_RULE } from "../../work-management/index.ts";

/**
 * What `factory_guide` answers: how Work and Factory fit together, which no single tool's
 * description says. Every tool it names in backticks must be published (see guide.test.ts).
 */
export const factoryGuide = (queueLabel: string) => `How Work and Factory fit together

Work holds the items. Factory delivers one item as one pull request.
- Ready: an item that is todo, not blocked by an open item, with no open thread, no delivery in progress, no result waiting on the owner and no label "${FACTORY_NEEDS_OWNER_LABEL}".
- An item labeled "${FACTORY_NEEDS_OWNER_LABEL}" waits on the owner: Factory never starts it and the queue skips it as needs_owner. Do not deliver it; tell the owner. It starts once they remove the label.
- The queue: Ready items with the label \`${queueLabel}\`. Factory takes them by priority, then oldest first, up to the project's Deliveries at once.
- A delivery: an author writes on a new branch, the server runs the project's verify command, reviewers check the verified commit, failures go back to the author for a limited number of rounds, then a pull request, the merge, and the item is done.
- A blocked delivery waits for the owner and holds no place in the queue.

Write an item Factory can finish
- ${WORK_ITEM_SIZE_RULE} Order the parts with blockedBy.
- Title: the behavior once it ships, as a sentence.
- Body: who asked and when; the evidence, with file paths and names; the behavior wanted, as a short list; the tests that prove it and fail without it; what not to require.
- Name code by path and symbol, and say what must stay as it is.
- Look first with \`work_list\`, so you do not write an item that exists.

Plan an item
1. \`work_read\` it with withParent and withDocuments.
2. Read the pages it lists with \`work_read_document\`.
3. Hand the items to the owner with \`work_propose_items\`, not in your reply or in files. Only the owner creates items from a proposal.

Work through it
1. \`work_create\` each item, with priority and blockedBy.
2. \`factory_queue\` with add to queue them, or \`factory_deliver\` for one item now.
3. \`factory_status\` with no delivery and no item shows the project: what runs, what holds the queue, what is queued and what finished.
4. Blocked: read needsYou. Change what you can, such as the item's text, then \`factory_control\` with resume. Otherwise tell the owner what it needs.
5. Do not poll. Wait with \`factory_wait\` when you have it, or look again later with \`schedule_task\`.

Only the owner changes Factory settings and merges when merge is not automatic.
`;

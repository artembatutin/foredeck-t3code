# Work management

The fork's Work module (`fd` feature `work-management`) lists items from Work
sources, lets every surface and agent act on them, and links them to threads.
Server code is in `apps/server/src/fd/work-management/`; contracts are only
reachable through `@t3tools/contracts/fd/work-management`.

## Contracts never import orchestration

`environment.ts` imports the Work contracts index for the capability,
`project.ts` imports `environment.ts`, and `orchestrationV2.ts` imports
`project.ts`. A Work contract that imported `orchestrationV2.ts`, `project.ts` or
`environment.ts` would close an ESM cycle that fails at module load. Work
therefore declares its own creation-source and workspace-strategy literals and
the server maps them. `imports.test.ts` locks this.

## Migration ledger

Work owns `fd_work_*` tables and its own `fd_work_migrations` ledger, migrated
after core. Core migration ids belong to upstream; a fork entry in the core
manifest would collide with upstream's next migration. Effect's migrator compares
ids only, so ledger entries are only ever appended. A ledger that recorded a
different name under an id is refused instead of skipped (see
`persistence/WorkMigrations.ts`).

## Links live in Work, not on the thread

Thread links are rows in `fd_work_thread_links`, never fields on the thread
shell, so core projections and upstream merges stay untouched. A link's thread
and item need not share a project: linking does not compare them, and the project
assistant's thread lives in the scratch project. An item's project is its source's,
so read it from the source, never from the thread. Item ids are
canonicalized per source kind (`model/itemId.ts`) before they key locks, caches
or link rows, because trackers accept several spellings of one item. A link is
written before a thread launch so a concurrent start of the same item sees it,
and starts of one item are serialized in-process (one server owns a T3 home).
While the launch runs, an in-memory reservation (`WorkService.reserveLaunch`)
marks the link live however long the launch takes; a launch that ends without a
thread removes its link. A link without a thread or a reservation is a launch
that died with the process and is dropped.

The sync reactor drops links when their thread is deleted, and on settlement
settles the links that existed when the thread settled: only the item's detail
still lists them, marked, while the thread is not archived. It records each linked run's
terminal status, which is how a client knows to offer "Mark done?" or "Back to
todo?". Factory-origin links (`origin: "factory"`) offer no reverse prompts,
because a Factory thread's run is one stage of a delivery, and the delivery, not
the thread, says when it ended; Work stores the origin but never imports
Factory. Factory launches through `WorkService.linkLaunch`, which writes and
reserves the link before the launch like Work's own starts. A link written after
the launch would miss a run that ended first (preparation runs in the background):
the run tail finds no row, and the sweep ignores outcomes older than the link.
Settling is the owner saying the thread is finished, so
unsettling does not bring the link back. The thread event tail is live only: a
sweep at boot and every five minutes recovers outcomes committed while the
reactor was not listening, drops links the tail missed and refreshes the
displayed snapshot fields. Nothing polls item lists.

## A result that waits is one row

A link dies with its thread's settlement, and core settles threads by itself, so
"a run ended and the owner has not answered" cannot live on the link.
`fd_work_item_results` holds one row per item for it, written when a plain
link's run ends (the reactor, and the sweep before it drops a settled link whose
outcome the tail missed) and when Factory reports a delivery ended
(`WorkService.deliveryEnded`). The row is two things at once, on purpose: the
hold that keeps the item out of Ready and out of every unnamed delivery
(`workItemHeld` in contracts, shared by `FactoryService.startNext`, the
assistant's unreviewed start and the clients' views), and the licence to close
the item when its pull request merges. Two records of that one fact would react
to the same events with different lifetimes. So a close needs no once-only
marker: whatever counts as the owner acting (their status write, any write to
done or cancelled, a new thread or delivery, Dismiss, the source disconnected)
deletes the row, and a close without a row never happens.

The row also carries what Work cannot see happen. `item_status` is the status
the run left: a different one at close time means someone moved the item in its
source, where no write passes through Work. `close_after` is the earliest merge
that may close: the run's request (or the link, if later), so an old merge on a
reused thread closes nothing, and the moment the setting was turned on, so
enabling it never acts on results that already waited. A thread linked to the
item later than the row's own also refuses the close: a run of the older thread
that ends afterwards rewrites the row, but newer work is open.

A close is refused for a reason a retry cannot change (several Jira transitions)
once, and the row remembers it; a passing failure is retried by the sweep while
the thread the row names still shows the merged pull request. Core stops reading
the pull requests of settled threads (`PullRequestSyncReactor`), so a merge
after settlement is never seen; the setting's copy says so rather than promise
it. The sweep also drops rows whose item reads closed, since a tracker's own
close never reaches Work; an item it could not read keeps its row.

Whether a kind can be closed from here is the adapter's own declaration
(`capabilities.closeOnMerge`), not inferred from its writable statuses, and
`closeOnMerge` in a source's config has no decoding default: a save without the
key, from a client built before the setting, keeps the stored value.

A Jira source's named status moves (start, pull request, merge) are skipped, never
retried, when the workflow offers no single transition to the status: none, several,
or one that needs fields. Nothing about the workflow changes on its own between
attempts, so a retry would only re-read the issue every sweep and could move it
long after the moment it stood for, over whatever the team did meanwhile. The
reason goes on the held result, where the owner already decides what happens next;
a skipped merge move marks the row refused like a close. `fd_work_status_moves`
keeps, per item, the Jira status Work last left or read at a start, and the pull
request it last answered: a status other than that one means someone moved the
issue in Jira, where no write passes through Work, and the issue is left alone.

Nothing tells an agent-named start from a scheduled one, so `factory_deliver`
with an item and `work_start_thread` deliver a held item and clear its hold.

"Changed since the thread started" compares scope fingerprints, never revisions:
a revision moves for every comment, Markdown note, status and assignee, which is
what guards a write but says nothing of what the item asks for, so Factory's own
progress comments would otherwise read as changed requirements. A link stores its
fingerprint once when it is written, and the display refresh leaves it alone. A
link stored before fingerprints existed has none and never claims a change, since
nothing says what its thread saw. Each source takes the fingerprint from the whole
body, before cutting that for the wire: a bounded body cannot see an edit past the
cut, and a comment growing a Markdown task across the cap would flip its truncation
and read as a change. Everything that judges an item reads this one value, so a
capture and a delivery's opening see what a link does.

## A proposal is its own row

An agent's proposed items (`fd_work_proposals`) are neither a comment on the parent
nor links: nothing about them exists in a source until the owner creates, and a
Markdown or plan-mode caller may have no parent to comment on. The owner edits the
list while the agent may propose again, so the whole list is one row guarded by a
revision; a stale save is answered with the current list rather than merged. A
create stores each entry's outcome as it happens and skips entries with an item,
so a retry or a create cut short by a crash makes nothing twice; the client request
id built from the proposal and entry ids also dedupes a retry that lands while the
first attempt still runs. The proposal belongs to its thread, not to an item, so
thread deletion removes it, and Factory's plan stays the separate, delivery-owned
flow.

## Canonical checkout

Markdown sources read and write only the project's primary checkout. A thread's
worktree has its own copy of the task files; edits there reach Work after the
branch merges. That is why started threads are told to change status and notes
through the `work_*` tools (which write the canonical copy) and to leave task
frontmatter alone in their worktree.

## Comment lookups read the whole history

An item read returns a bounded list of the newest comments, so a comment missing from it may still
be there. `WorkService.findComment` pages through every comment instead, for a server module that must
tell whether a comment it may have posted landed, as Factory does after a crash. No transport
exposes it, so a full history never crosses the wire.

Its none must mean the comment is not there, since a caller posts on it. A lookup that cannot read
every comment fails instead: a Markdown file that does not decode as an item, or a Jira walk whose
offsets moved under it. Jira pages by offset, and a comment deleted between pages would hide one,
so each page after the first starts at the last comment read, and a walk that loses it starts over.

## The one read outside a Jira project

A Jira source refuses every key outside its project (`projectIssueKey`), because its token may
reach every project of the site. `work_read` with `withParent` is the one exception: the adapter
reads the item first and then reads exactly the key Jira returned as its parent, never a key the
caller names, and only its description. Nothing writes through it, so an agent can read an epic's
initiative in another project without gaining any other key there.

`work_read_document` follows no link it is handed. The adapter fetches a page only when the URL is
on the site's own origin under `/wiki/` and names a page id, checked before any request, and when
that page id is among the pages the item (or its parent) links to at the time of the call. It then
builds the Confluence API path from the id alone, and the transport refuses any path outside
`/rest/` and `/wiki/api/v2/`. A token that cannot read the page fails that read only, as a
refusal, so the source never shows as needing a token.

## Agent grants

MCP callers get Work grants from what they may change, in `mcp/actor.ts`: a
read-only client or a plan-mode thread reads; any other caller may also write
items and start threads. Thread starts from MCP pass the caller-ceilinged modes
from `McpToolAccess.startsThreads` through unchanged, because thread creation is
not re-checked against the caller downstream. Agent comments carry an
attribution trailer and disarm bot mentions, since they post under the owner's
credentials.

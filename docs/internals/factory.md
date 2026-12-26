# Factory

The fork's Factory module (`fd` feature `factory`) takes a Work item through a pipeline of stages
on real threads. Server code is in `apps/server/src/fd/factory/`; contracts are only reachable
through `@t3tools/contracts/fd/factory`. Terms are defined in the [glossary](./glossary.md#factory).

## The engine is pure

[`advance`](../../apps/server/src/fd/factory/pipeline/engine.ts) folds one event into a delivery
and returns the effects to perform; [`FactoryWorker`](../../apps/server/src/fd/factory/FactoryWorker.ts)
performs them and feeds the results back as events. The engine takes no services, I/O or clock
and never mutates its input, so a delivery's events replay to the same state and every transition
is tested without threads or Git. An event that does not answer what the delivery awaits changes
nothing, so a late or repeated event is harmless. Keep decisions in the engine and I/O in the
worker.

## Own migration ledger

Factory owns its `fd_factory_*` tables and its own `fd_factory_migrations` ledger, migrated after
core, for the reason [Work keeps one](./work-management.md#migration-ledger). Effect's migrator
compares ids only and skips every id up to the highest recorded, so ids are only ever appended. A
ledger that recorded a different name under an id is refused rather than silently left on an older
schema (see [`FactoryMigrations.ts`](../../apps/server/src/fd/factory/persistence/FactoryMigrations.ts)).

## Evidence stays out of the repository

Verify and setup logs and receipts go to `<T3 home>/userdata/fd-factory/<deliveryId>/`, the
server's state directory, through
[`FactoryEvidence`](../../apps/server/src/fd/factory/verify/FactoryEvidence.ts). In the worktree an
agent could edit it, and writing it would dirty the tree a receipt must find clean.

## One worktree per delivery

The first thread of a delivery launches on a new worktree and branch; every later thread reuses
that worktree, so one branch carries the delivery's commits and becomes its one PR. Settle checks
judge only commits after the task baseline, which is set once. For the first thread (a single
item's author, a parent's planner) it is the branch's creation entry in its reflog, because
preparation creates the worktree after the launch returns, from whatever the base ref names by
then: a commit resolved before the launch can be stale. Without a reflog, that commit stands only
while HEAD has not moved, and otherwise the launch fails rather than guessing. See
[`FactoryThreadEffects.ts`](../../apps/server/src/fd/factory/FactoryThreadEffects.ts) and
[`settle.ts`](../../apps/server/src/fd/factory/git/settle.ts).

A parent's children share its worktree and branch, and each child's baseline is assigned when its
parent starts it: where the parent's branch started for the first child, and the commit the task
before it was approved for (its `lastReviewedSha`) after that. Not the HEAD its author finds: a
commit made while the plan waits at the gate, or between two children, is then judged by the next
child's settle check and review instead of passing into the branch unreviewed. A parent stored
before planner launches recorded where its branch started has it read from its branch's reflog
at its next child start, and keeps it. A first child an earlier server already started counts only
if it started there: that server took HEAD, and the child's review then missed the commits before
it. A reflog that no longer holds the creation, or a first child started elsewhere, refuses the
start, and the parent blocks rather than record a later commit as its base. Such a parent takes no
child's approval before it has that commit either: the engine has it take the child's start again
first, so a one-child plan cannot leave its children with the base unknown.

A project of several repositories gets one workspace, core's task folder: every repository a
worktree on the delivery's one branch, the project folder's own first when it is a repository.
Factory builds no layout of its own. The workspace is one identity: verify runs once in its project
folder, its receipt pins every repository's commit together, review and record judge them together,
and the repeated-failure fingerprint follows the whole workspace, so a change in any repository is
a new attempt. Merging is not atomic, since a host merges one pull request at a time: Factory checks
every one first, merges in the project's order and stops at the first refusal, and a partly merged
delivery blocks rather than undo the merges that landed. See
[`deliveryWorkspace.ts`](../../apps/server/src/fd/factory/git/deliveryWorkspace.ts).

Core does not lay out submodules: a worktree checks them out itself, detached at their pins. So
Factory reads them from each repository's checkout whenever it reads the workspace, after every
repository so positions in `repositories` hold, and stores one (`submodules`) only once the PR stage
publishes it. A submodule's baseline is the commit its repository pinned at that repository's
baseline, so nothing is recorded at launch. It counts as changed only when its head is on no
remote-tracking branch but the delivery's own: a pin moved to a commit its remote already holds is
the pinning repository's change, which keeps detached submodules out of the settle rules. The PR
stage pushes each changed submodule before the repository that pins it, deepest first, and the
pinning repository's gate accepts a pin to exactly the commit it publishes; any other pin to a
commit made only here still blocks.

The merge takes each submodule first, innermost first, whatever the saved order says. A squash or
rebase merge gives the submodule's work another commit, and the pinned one is then on no branch
but the delivery's, lost once that branch goes. So before a repository merges, each of its merged
submodules is pinned to a commit its base holds: the pin stays when the base holds it, else it
moves to the host's merge commit (or the base's tip). The move runs as a refresh round of `pins`,
committed on the delivery's branch and verified again; like a base refresh it keeps its review,
unless the new commit's tree differs from the one reviewed, as when the submodule's base moved, and
then the workspace is reviewed again. A submodule's merge a host only queues holds back the merges
after it; once its watch reports it merged, an automatic pipeline asks for the merge again. A merged
submodule does not stand for its repository having merged, so every repository's base is still
checked for moves before it merges. Factory never deletes a submodule's branch itself. See
[`submodulePins.ts`](../../apps/server/src/fd/factory/git/submodulePins.ts).

## Setup runs before the author's opening turn

Factory setup belongs between worktree preparation and the author's opening turn: before
preparation there is no checkout to set up, and after releasing the opening run the author could
already use an unprepared checkout. Core starts that run as soon as preparation releases it and
fails it when preparation fails, including failure to start the project's own setup script.
[`FactoryWorker`](../../apps/server/src/fd/factory/FactoryWorker.ts) therefore supplies setup only
for author launches, and
[`FactoryThreadEffects`](../../apps/server/src/fd/factory/FactoryThreadEffects.ts) places it before
the opening message. A child's author uses the parent's existing worktree, so Factory runs setup
there before the ordinary launch, leaving core's preparation gate intact. A single item's launch
creates the worktree without an opening message; Factory waits for readiness through the setup
tracker, blocks if preparation ended short, then runs setup and sends the message itself.

A replay must neither run setup nor send the opening turn twice. The opening message decides:
once it exists the replay runs nothing and returns its run. Factory sends it under the command id
core's own launch would, so a replay that no longer runs setup (its command cleared since)
replays that command instead of queuing a second turn. A replay before the turn was sent cannot
lean on core either: core schedules no preparation for a launch it already accepted, and a
preparation a restart cut short can leave the delivery's branch with or without its worktree and
the thread recording neither, since core's cleanup of an interrupted preparation removes the
worktree, keeps the branch and clears the thread's workspace. Asking core to create the worktree
again would only collide with that branch. So the replay reconciles with Git: an existing recorded
worktree must match Git's checkout of the original branch, never the project's own checkout.
Otherwise it adopts that branch's checkout, attaches the retained branch or creates it from the
base ref. Recovery refuses owner-used threads before setup or checkout changes, using core's
atomic empty-thread and expected-path guards. The branch, its baseline and existing work carry
over. Core hands off a message-less launch's workspace before publishing agent readiness, so
shutdown cannot remove it while asynchronous project setup is still observed. A replay at that
readiness sends the opening turn after Factory setup without waiting for the observer; after a
restart it launches into the recovered worktree through core's ordinary gate. The worker checks that
the delivery still awaits the launch once setup ends, so a cancel meanwhile sends no turn; one
landing after is stopped as any cancelled launch's run is. Only author launches run setup,
through the verify runner with the verify timeout and its log in the delivery's evidence; a
failure blocks the delivery with fixed text naming how the command ended. Setup deliberately
creates no verification receipt: it prepares the author's workspace, rather than judging a clean
commit ([`FactoryVerifyRunner.ts`](../../apps/server/src/fd/factory/verify/FactoryVerifyRunner.ts)).

## Prompt rules come from the canonical checkout

The delivery worktree is the code being judged, so letting it supply prompt overrides would let
the author change the next review's rules. Every launch and follow-up instead reads the applicable
`.foredeck/factory/prompts/<name>.md` from `ProjectStore.workspaceRoot`, the same canonical
checkout Work uses. A delivery started without a review reads it again rather than freezing it, so
the owner can repair an unusable override and resume without starting over; a
[reviewed delivery](#a-reviewed-delivery-runs-what-its-owner-reviewed) takes only the text its
owner reviewed. Later reviews read `review.md` again; integrate reads its own `integrate.md`. Files
present only in the delivery worktree have no say. See
[`FactoryThreadEffects.ts`](../../apps/server/src/fd/factory/FactoryThreadEffects.ts) and
[Work's canonical checkout](./work-management.md#canonical-checkout).

An override replaces only a renderer's rules section; server-owned facts, structured fields and
submission instructions stay in the renderer. Missing files preserve the built-in text exactly.
Present but unusable files fail the effect instead of silently falling back: the reader checks
canonical containment, regular-file type, the 64 KiB bound, UTF-8 and nonblank text. The error
names only the prompt, never its contents
([`overrides.ts`](../../apps/server/src/fd/factory/prompts/overrides.ts)). This changes agent
instructions, not the server's plan, review or receipt validators.

## A delivery's launches stay under its starter's mode

A start can carry a runtime-mode ceiling, which the delivery keeps; an agent's start passes its own
mode, like Work's thread starts (see [agent grants](./work-management.md#agent-grants)). Nothing
downstream checks a launch against its caller, so Factory applies the ceiling itself, at every
launch, a resume's replay included: the narrower of it and the project's default at that moment.
Storing the mode resolved at start instead would let a later launch outrun a default the owner has
narrowed since. A reviewed delivery runs in the very mode its owner reviewed or not at all, as
[below](#a-reviewed-delivery-runs-what-its-owner-reviewed). The thread's mode alone is not enough: the server runs a mode a provider does not
offer as one it does, and without approval-required that can be broader
([`RuntimePolicy.ts`](../../apps/server/src/orchestration-v2/RuntimePolicy.ts)). So a capped launch
asks only for a mode its provider advertises, read from the instance registry as that policy reads
it, stepping down to the broadest within the bound, and fails before anything runs when none is.
The ceiling bounds launches only; a turn on an existing thread runs in the mode the thread has,
which its owner may change.

A host's policy can refuse a mode outright, which `supportedRuntimeModes` must not express: a mode
missing from it runs as another one, so a refused mode listed there would silently broaden or narrow a
run instead of explaining why it cannot. Codex reports that policy on the provider snapshot, and a
launch or a follow-up turn in a mode it refuses fails before anything is dispatched, naming what it
allows. A turn is judged as well as a launch because a thread's owner can change its mode and a later
probe can learn a refusal. Nothing steps to another mode for the owner, a reviewed delivery included.
Only a known refusal counts: a read that failed, or an adapter with no such policy to read, runs as it
always has. Every automatic turn is judged too, on any thread: Factory's gate fails the consult of one
the host refuses, dispatching nothing, so its producer asks again by its own means and the next ask after
the owner's choice runs it. A turn on a delivery's thread is noted on `FactoryChanges`, in memory, and
listed under its root and the delivery that launched it, judged again on each read. A reviewed delivery's
review judges it first, and blocks the delivery. A governed agent's delegation is refused the same way.

## A reviewed delivery runs what its owner reviewed

A delivery started from a review receipt carries `reviewedExecution`
([`reviewedExecution.ts`](../../apps/server/src/fd/factory/reviewedExecution.ts)), and none of its
effects read `FactorySettings`: its roles' selections with their options (a defaulted role as it
resolved), its commands, its limits, per-command timeout, severities, effort and pipeline. An owner
approved those values, so a settings edit must not quietly run something else. A settings edit
still shapes the next delivery; an assignment queues on its receipt, whose claim copies it onto the
delivery, so nothing moves in between, and a replay of the start under the same id with another
review is a conflict. Deliveries started without a receipt stay as this page describes them
elsewhere and read settings as each step runs. Only the owner's review creates a receipt
([below](#the-owners-review-compares-late)): `factory_deliver`, `factory.deliveries.start` and
`assistant_assign` stay receipt-less, and an agent has no tool for it.

A review is a ceiling and never a grant, so freezing it could not be the whole answer. Authority is
still read at each step: the assistant's admission refuses a revoked brief, capture, manager or
project as for any managed root, and
[`checkReviewed`](../../apps/server/src/fd/factory/FactoryThreadEffects.ts) refuses, right before
any effect but a close-out, a repository other than the one reviewed, a pipeline this server no
longer ships, a project default narrower than the reviewed mode, or a provider of a role the delivery
uses no longer offering that mode, even for an effect that runs no agent: narrowing must stop verify
and publication too, not only the next launch. A launch or turn is also refused for a thread raised
above the reviewed mode, or a model or option its provider no longer offers. Nothing is substituted
or stepped down, since a mode nobody reviewed is exactly what this prevents; the delivery blocks,
naming what differs. The review therefore resolves its ceiling down to what the project and providers
allow when it is taken.

The repository is bound by where publication goes, asked of what publishes rather than worked out
in Factory, since a copy of that resolution misses whichever input it does not repeat. Git's driver
names the remote a push picks, whose push URLs and fetch URLs are kept apart because two remotes
exchanging URLs leave any one set of them unchanged; a branch's upstream remote, once it has one,
must name the same destination. The source control provider names the repository its pull request
would target through `resolveChangeRequestRepository`, the resolver its `createChangeRequest` calls.
GitHub is the provider that chooses for itself: its answer follows `GH_REPO`, the
`remote.<name>.gh-resolved` mark `gh repo set-default` leaves, and its precedence among remotes, so
`origin` need not be the target even when nothing about `origin` changes.

A provider that gives no answer cannot be held to a target, so a reviewed delivery refuses it, when
the review is taken and before every effect, naming the capability it lacks. No Git setting shows
what `glab`'s config, `az devops configure` defaults or a Forgejo CLI login choose, so a hash of Git's
settings proves nothing about GitLab, Azure DevOps or Forgejo. Bitbucket and GitCafe do follow a
remote, but stay refused until a reviewed delivery needs them and they answer, rather than each
provider's rules being repeated here. Deliveries without a review are unaffected, and a repository no
provider hosts binds no target, having no pull request to misdirect.

The binding also holds a hash of all `remote.*` and `url.*` Git settings, which is what can choose
among remotes through Git. Any change to those blocks until it is restored or the delivery is
reviewed again, adding an unrelated remote included: refusing a harmless change costs a review, while
missing a real one publishes somewhere nobody reviewed.

An option is bound the same way: a reviewed option must still be one its model's descriptors offer,
with a value of its type. Otherwise the delivery blocks, since core would drop or misread what it
cannot represent. A model listing no descriptors offers no option.

Bound turns always send their role's selection, because a thread's own can drift and core runs a
turn on it by default. The mechanical fix-commit turn still uses medium for that turn alone. Core
sends an automatic turn with the thread's selection, so
[`FactoryAutomaticTurns`](../../apps/server/src/fd/factory/FactoryAutomaticTurns.ts) checks it and
sets the reviewed selection back first; a turn the review does not allow fails its consult, leaving
its producer to ask again, and a delivery waiting on its pull request blocks so the owner sees why.
The trap is that a family holds threads no role names: a reviewer a later review replaced, and
delegated threads. Both can still be woken, so the delivery is judged before any role is looked up. A
replaced reviewer keeps its role's selection, known because an author's and a planner's launches are
recorded and never replaced. A delegated thread has no reviewed selection, its delegator chose it, but
stays under the reviewed mode; `delegate_task` is refused the same way, since it starts a run.
A native wake has no producer to ask again and can wait long after it was handed, so it is judged
when it would run: the kept dispatch carries the check, and one refused then stays kept with its
demand blocked, rather than being lost, until a later grant finds what it needs restored.

The seven prompt overrides replace Factory's rules, so they are bound too: by hash, or an explicit
`absent`, from the canonical checkout. What is hashed is what renders, read once, so nothing can
change between the two. An edit, addition, removal or unusable file blocks before that launch or
turn, naming only the prompt; restoring its exact bytes lets a resume go on. Only these seven are
bound. `AGENTS.md` and other repository files are the code under change, not execution settings.

Counts are cumulative, not per resume. A review approves rounds and fix-commit turns for the whole
delivery, so a resume keeps what was used and forgets only failure fingerprints: stopping and
resuming must not mint work nobody reviewed. A turn is charged when it is issued, so one whose result
a restart lost stays charged. A failed one is given back only when the durable record shows it
started no run: a turn refused for a changed prompt spent nothing, and restoring the prompt has to be
enough to go on. An exhausted count blocks saying what was used of what was approved, and only a new
receipt of a later version raises it, through `FactoryService.rebindReviewed` as the owner's review
applies it, which replaces all of what the delivery runs on and so also takes it past drift that
blocked it; the delivery remembers the receipts it replaced, so an earlier one can never authorize
more.
`verifyTimeoutMinutes` stays the per-command timeout; no aggregate time budget exists to track, or to
lose across a restart.

A receipt authorizes one attempt, so an idea with any receipt never queues without a new one.
`enterQueue`, which every receipt-less route passes, and `retryReentry` refuse it in the transaction
that would write the attempt. The check is the idea's, not the assignment's or the capture's: a fresh
assignment id, another executor, a legacy assignment of the same idea and a capture abandoned and
made anew would each miss a narrower one, and run on settings and allowances nobody reviewed. For the
same reason a receipt is not attached while another assignment of the idea queues. A further attempt
takes a fresh owner review, which starts from new values and a new receipt.

### The owner's review compares late

[`ownerReview`](../../apps/server/src/fd/assistant/ownerReview.ts) serves a client, not an agent: no
live MCP caller exists to reuse, so `WorkCapture.captureAsOwner` writes under the session's own grants
and the session is read again before anything is recorded. A hash checked before the capture would say
nothing of what its write left or of what moved during its I/O, so a start reads everything again
afterwards and judges the database's part in the transaction that records authorization, receipt and
assignment. That part includes the settings and prompt overrides, since Factory's settings writes share
no lock with the assistant: only a transaction shuts them out. Where publication goes takes Git and a
provider to ask, so it is asked once more right before that transaction instead, and the captured item
is read after that, as the last wait before it, since an item is what an owner is most likely to edit.
Two outside reads cannot be atomic with each other, so a change after the last read of either is left
to the checks that follow. Nothing here is atomic with a tracker: an item edited after the last read is caught by the
link's fingerprint before the claim starts anything, and a file or remote by the binding before the
effect it affects, so a late change can stop a delivery but never run under a review of something else.
A capture a refused start left stays for recovery with no authority, having cleared the brief's.

The review version has to be stable across the capture it causes, or a retry after a partial failure
would call its own capture a change. So it holds no capture state, only what the item would say, and
the capture's identity once one exists: a version taken before there was one stays good for whichever
capture exists now, since its content is compared anyway, while one taken of a capture is stale once
that capture is replaced. It holds the latest revision that changed the scope, so a scope that changed
and came back is a new review even though it reads the same. It also holds the idea's attempts, which
is what keeps it from being a content hash anyone could replay: when an attempt ends the version moves,
so only a fresh read, which is the fresh review, gets a new attempt. The confirmation's request id is
the idempotency key across all of this, so a repeat finds what it did, in `fd_assistant_review_starts`,
rather than comparing again.

A confirmation that rebinds a delivery at rest also resumes it, and a repeat must finish that if a
failure cut it short without ever resuming the delivery again. Its status cannot tell the two apart:
stopped may mean not resumed yet, or resumed and stopped since. So the rebind's step records the resume
it owes (`reviewResumeOwed`) and the next resume's step clears it, whoever asks for it. A confirmation's
resume is judged against that record inside the step that resumes, not before it: the assistant's
resume reads Work first, and one taken by hand during that read would otherwise be taken again.

A parent makes that harder, since rebinding its family takes one step per delivery and any of them can
fail. Which delivery is resumed is therefore decided when the owner confirms, and stored with how many
effects it had issued: judged again by a repeat, a child resumed by hand meanwhile would hand the
obligation on to its parent, and the next stop would be resumed by a confirmation already spent. That
delivery is rebound last, so a resume owed means the whole family stands under the review, and one that
ran on since refuses the review altogether rather than take it late.

## Agents start deliveries with Work's grant

`factory_deliver` starts threads, so it takes the grant Work gives an agent for starting threads
([agent grants](./work-management.md#agent-grants), `actorFromCaller`): a read-only client or a
plan-mode thread only reads, and a thread caller acts only while its run is live. With a rule of
its own, a thread that `work_start_thread` refuses could start threads for the same item through
Factory. The caller's runtime mode becomes the delivery's ceiling. `factory_submit_review` and
`factory_submit_plan` are the exceptions: reviewers and planners work in plan mode by design, and
each tool records only the calling thread's own review or plan, so it checks instead that the
caller is the delivery's registered reviewer or planner
([`mcp/handlers.ts`](../../apps/server/src/fd/factory/mcp/handlers.ts)).

## The next Ready item is never a guess

`factory_deliver` with `next: true`, which scheduled tasks call, runs `FactoryService.startNext`:
Work's Ready (todo, unblocked, no open linked thread, where an idle thread and a launch Work holds
in flight count as open, as Work's own starts judge, and no
[result held for the owner](./work-management.md#a-result-that-waits-is-one-row)) and no active
delivery. It reads every page of every source before any start and tries the Ready items highest
priority first, then created first, so neither the web list's update order nor an edit decides the
pick; equals keep the order Work listed them in. Each pick goes through `start`, whose item lock
and active-item index settle a race; a pick refused as active is skipped for the next. A page that
fails, a stale page, an item Work lists as invalid and a source longer than the page bound
(`NEXT_PAGES_PER_SOURCE`) each make the call incomplete and start nothing, items read before the
gap included, for the reason a miss proves nothing to
[child creation](#child-items-are-found-again-before-they-are-created): the item not seen could be
the best Ready one. A stale page's own items are not taken either, since a stale Markdown listing
lacks files it never indexed, wherever they would sort. Markdown lists a task file it cannot read
with an unknown status and no labels, and its own status and label filters drop such files
without marking the page stale, so Factory lists a Markdown source unfiltered and filters it the
way Markdown does. The remote sources never list such items and keep their filters, which spares
reading every closed issue.

A project whose pipeline's `start` is automatic calls `startNext` itself, with the fixed
`FACTORY_AUTOPILOT_LABEL`, from [`FactoryAutoStart`](../../apps/server/src/fd/factory/FactoryAutoStart.ts),
only on the events that can free a start: a root delivery cancelled or blocked (a blocked one holds
no place against the limit, though its item stays active), or done in a project with no main check; a main check recorded (after a merge with a main check, this is the trigger, so a red
base holds the next start); settings saved with the setting on; Work's refresh epoch moving,
debounced; and once after the reactor's boot sweep. The services that see those events sit below
`FactoryService`, so they only signal
[`FactoryStartSignals`](../../apps/server/src/fd/factory/FactoryStartSignals.ts), one lane where a
project's attempts never overlap and a burst coalesces into one pending attempt; `FactoryAutoStart`
installs the attempt from above. In a project with a main check, `startNext` also holds while a
check is queued or running, as [`FactoryMainCheck`](../../apps/server/src/fd/factory/FactoryMainCheck.ts)
keeps in memory: the worker marks it before the step that stores a root delivery done, and the
check ends it before the signal it gives, so the debounced Work signal cannot start an item on the
result from before the merge. A failed check's one exception is the fix item it records with
its result: that item alone may start under the failure, and a passing check closes it, if nothing
started it, before its signal, or the lifted hold would start it like any other. Every hold
`startNext` reports clears only through one of those events, so no timer polls for them. Two timers
exist for what no event clears, one wake-up per project for whichever comes first: an item whose
own start failed (its branch, task folder, Work's read of it, or its parent's branch unless the
remote could not be read) is passed over and waits its retry delay while the items behind it start; and an attempt that
fails on anything else, such as a fetch shared by every item, retries the project after a delay
that doubles up to a cap. A success, or any signal not from that retry, starts the delay over;
a project whose start is no longer automatic drops it. Until the retry, clients read the attempt
as failed with its retry time, never its error, which stays in the server's log.

## Work never imports Factory

Work decides what to build and Factory decides how, so Work stays complete without Factory: the
dependency runs one way. Factory reaches Work only through Work's entries,
[`work-management/index.ts`](../../apps/server/src/fd/work-management/index.ts) and
`@t3tools/contracts/fd/work-management`, and the [boundary check](../../scripts/fd/check-boundaries.ts)
rejects imports of Work's private files. How Work treats Factory-origin links is in
[Work management](./work-management.md#links-live-in-work-not-on-the-thread).

## Contracts never import orchestration

Core's `environment.ts` imports the Factory contracts entry for its capability, as it imports
Work's, which Factory contracts import too. A Factory contract that imported `orchestrationV2.ts`,
`project.ts`, `environment.ts` or the root barrel would close the module-load cycle described in
[Work's contracts](./work-management.md#contracts-never-import-orchestration). Factory declares its
own literals and the server maps them;
[`imports.test.ts`](../../packages/contracts/src/fd/factory/imports.test.ts) locks this, and loads
the root barrel, `environment.ts` and the entry first in fresh Node processes for the reason below.

## Vitest hides native ESM cycles

Vitest's module runner tolerates import cycles that native ESM rejects while initializing a module.
Tests, typecheck and lint all passed while the server failed to load Factory's entry.
[`entry.test.ts`](../../apps/server/src/fd/factory/entry.test.ts) loads each Factory module that
another entry might import first, alone, in a fresh Node process. Core's runtime layer cannot be
the first module of its cycle to load, which is why
[`index.ts`](../../apps/server/src/fd/factory/index.ts) imports it last. Add a module to that test
when another entry starts importing it.

## Clients refetch on a change epoch

Clients follow `factory.deliveries.subscribe`, an epoch like Work's refresh epoch, and refetch the
deliveries and settings they show on each value; the stream itself carries no data. A listing also
shows what Work and the assistant hold, and a delivery resting on its pull request writes nothing
for days, so the epoch sent is the sum of Factory's own, Work's refresh epoch and the assistant's
priority counter: any of them moving refetches, and a resubscribe with nothing moved answers the
same value. Every Factory write that changes client-visible state therefore runs through
`FactoryChanges.transact`
([`FactoryChanges.ts`](../../apps/server/src/fd/factory/FactoryChanges.ts)), which moves the epoch
only once the write has committed, so a refetch on the new value reads it. Today the writers are
the start's insert, the worker's step (stop, resume, cancel, plan and review submissions and the
plan gate's actions are steps), the child deliveries a parent's approval stores and the settings
write; a new writer that bypasses `transact` leaves every client stale until something else moves
the epoch. Core's writes reach it the other way: a listing shows the requests pending on a delivery's
threads, which Factory never writes, so the reactor moves the epoch for a runtime request on a thread
of a family. That listing starts from the threads holding a request, not from its deliveries, since it
runs on every step of every delivery, and the assistant's overview shares that read for the same
reason: walking a family would cost more with every resume, however little waits.

`transact` opens the transaction itself rather than wrap a caller's. `withTransaction` commits
inside its own uninterruptible mask and raises an interrupt that arrived meanwhile as the mask
ends, so an effect wrapped around it sees an interrupted exit for a write that committed, and
would skip the move. Inside `transact`'s mask the write is restored to interruptible, and the
commit and the move run before any held-off interrupt.

## A listing reads what its items say, without letting them hold it up

Clients refetch deliveries on every step, so `factory.deliveries.list` cannot cost a tracker read per
delivery, and a tracker that is slow or down cannot cost the owner the list that says their work is
blocked. `FactoryService.listForClients` therefore asks each source once, through
`WorkService.currentSummaries`, for deliveries not done or cancelled, since Work's section has its
item on hand and the Factory page lists no others, gives up after a few seconds, and leaves out what
it did not get; a client says `Not available` rather than reading that as
unassigned. The assistant's overview reads the same way. An edit made directly in a tracker moves no
epoch until Work's sweep sees a changed title or status, and no sweep compares an assignee, so the
web Factory page also reads again when an owner returns to it and on the live interval. None of this
writes: an item's status and
assignee are its source's and a delivery's status is Factory's, so the item's status moves only at
the merge's close-out, however it reads beside the delivery. Queue rank comes through
`FactoryAdmission`, since Factory imports nothing of the assistant. It costs no tracker, and every
delivery takes it through the root's tombstone, not its assignment's link: Work's section goes on
showing a delivery that ended, or that a retry left behind, and its idea still has its rank.

## The reactor tail starts at the sweep's position

[`FactoryReactor`](../../apps/server/src/fd/factory/FactoryReactor.ts) reads the event log's latest
sequence before its boot sweep and tails the log after that sequence. A live domain-event stream
takes its position only when first pulled, so a sweep that ran before the subscription could miss
a run that ended in between, leaving its delivery waiting forever.

## Receipts are refused when verify changes the checkout

A receipt records one commit and tree. When the verify command moves HEAD or leaves the tree dirty,
the result no longer describes the recorded commit, so
[`FactoryVerifyRunner`](../../apps/server/src/fd/factory/verify/FactoryVerifyRunner.ts) refuses it,
keeps the log for diagnosis, and the delivery blocks. A tree that is dirty before the run is
refused without running.

## At most one active delivery per item

An item may have only one delivery that is not done or cancelled; a new one is allowed once the
previous delivery is terminal (operator decision). Two active deliveries of one item would race
each other on the item's status. A partial unique index enforces it in the insert's transaction,
so of two concurrent starts only one is stored (see
[`FactoryDeliveryStore.ts`](../../apps/server/src/fd/factory/persistence/FactoryDeliveryStore.ts)).
Item ids must be in Work's canonical spelling, or one item could hold two active deliveries. A new
terminal status needs a new index migration.

A new delivery starts over on a branch and worktree of its own (owner decision): the branch Work's
thread starts would name, or the first of `-2`, `-3`, … after it that no earlier delivery of the
item recorded and no ref in the repository holds
([`freshBranch.ts`](../../apps/server/src/fd/factory/git/freshBranch.ts)). The recorded names
matter as much as the refs: a delivery cancelled while its launch was preparing creates its branch
after the next start has looked. A cancelled or finished delivery keeps its branch and commits (its
worktree may go, see the close-out below); continuing that work is a resume of that delivery, never
a new one. A repository Git
cannot read is left to the launch to report, as `checkWorktreeBase` leaves a base it cannot
resolve. A repository with no commit yet is refused at start, though: core launches a thread there
without a worktree and its base check lets `HEAD` through, so Factory reads HEAD itself
([`headCommit.ts`](../../apps/server/src/fd/factory/git/headCommit.ts)). Starts of one item are
serialized in-process from reading its earlier deliveries to storing the new one, as Work's thread
starts are: a delivery stored and cancelled in between would free the active-item index and leave
both deliveries on one name.

### An item no delivery holds does not stay in progress

A delivery's launch moves a Markdown item to in progress, and its cancel moves it back. Anything
that ends a delivery without that undo (a crash between storing the cancel and the undo, or a
delivery row this database no longer has) would leave the item in progress, and the queue reads
only todo items, so Factory would skip it with nothing showing it stuck. Every queue read, and a
check of every project at boot, therefore moves back to todo, with a note, an item that a Factory
launch auto-started when that delivery ended cancelled or is missing and no delivery of the item is
active. A done delivery's item is left as its close-out left it, held in progress for its owner
after a merge
([`FactoryService.repairDrift`](../../apps/server/src/fd/factory/FactoryService.ts)). It goes
through Work's `undoAutoStart`, so a thread linked since, or an item someone moved, is left alone,
and it runs under the item's start lock, so a delivery starting at that moment counts as active.

Delivery rows are never deleted. The deliveries this was found on (2026-12-13) never reached the
owner's database: a second server with its own database ran the autopilot over the same checkout's
Markdown items, and its links and rows went with it. This server cannot tell such a server's live
delivery from a dead one, so the repair keys on its own links only; never run a server with the
autopilot on over a copied database against a real checkout.

## A review judges the verified commit

A passing receipt starts the review stage, and every review is judged against the commit and tree
that receipt recorded. A submission made after HEAD moved, or with a dirty worktree, is refused and
the delivery blocks rather than retrying: the reviewer works read-only in plan mode, so a changed
commit means the review describes code no receipt covers. The reviewer's launch leaves the task
baseline alone; settle checks keep judging the author's commits after it. See
[`FactoryReview.ts`](../../apps/server/src/fd/factory/FactoryReview.ts).

Deliveries a Phase 1 server stopped at their verified checkpoint load without review fields or a
recorded checkpoint and stay `stopped` at `verify`; nothing moves them on its own, and a resume
verifies them again.

## One accepted review per round, acted on when the run ends

A `factory_submit_review` call arrives while the reviewer's turn is still running. It is judged and
recorded under the delivery's step lock
([`FactoryWorker.stepWith`](../../apps/server/src/fd/factory/FactoryWorker.ts)), so the run's end
cannot land between the checks that admit it and the record. The accepted review waits for the run
to complete: a run that fails after submitting still blocks as a failed run, and the reviewer's turn
is never cut short. A run that completes without one has the fenced JSON of its last assistant
message judged the same way, for providers without t3 tools. The first invalid submission in a
round, on either path, is answered once (by the tool's failure in the same turn, or a retry turn on
the reviewer thread); the second blocks. A planner's plan follows the same rules in each plan round.
It is taken only while the planner thread is live in the very run the delivery awaits, read under
the lock: a tool call names its thread, not its run, and a turn queued behind the planner's run can
start before that run's end reaches the delivery; that turn's plan must not stand as the earlier
run's ([`FactoryService.submitPlan`](../../apps/server/src/fd/factory/FactoryService.ts)).

## The owner's plan edit lives in the state, not the evidence

At the plan gate the owner edits, rejects or replans the plan, each decided under the delivery's
step lock on the plan stored then, and refused anywhere but the gate
([`FactoryService.ts`](../../apps/server/src/fd/factory/FactoryService.ts)). By owner decision an
edit may change only the tasks' titles, summaries, criteria and test plans, their order and which
stay, and must pass the planner's validator; ids, kinds, likely paths, risk and the note stay the
planner's ([`plan/edit.ts`](../../apps/server/src/fd/factory/plan/edit.ts)). The RPC payloads carry
the edited plan as any value and the replan note as any string: the RPC server turns a payload
that fails decoding into a defect before any handler runs, so the server judges both itself and a
malformed one is refused as `invalid_request` with Factory's fixed text. Its `fields` name where
the problems are, as a recorded task's id and the client draft's field, never what they say: the
validator's descriptions quote the owner's text, so the client words each field itself. The edit
replaces the tasks in the delivery's state while `plan.json` keeps what the planner submitted, so
approval freezes the state's tasks, stored as the delivery's task rows in the step that approves. A
replan is a new plan round opened by a turn carrying the owner's note; the gate's attempt it leaves
ends failed, and the next accepted plan replaces the old.

## Child items are found again before they are created

Approval runs child creation as a worker effect
([`FactoryChildren`](../../apps/server/src/fd/factory/FactoryChildren.ts)): one item per task in
the parent's Markdown source, under the parent, then a field-only update making it blocked by the
previous task's child, since Work's create takes no dependency. Neither write is idempotent across
a restart: Work replays a `clientRequestId` only from memory. So each child is recorded on its task
before the next is created, and each task is claimed before its create, as Work comments are. Only
a claimed task without a record can have a child from a run that stopped between the create and
the record. Its body opens with a reference naming the delivery and task
([`plan/childItem.ts`](../../apps/server/src/fd/factory/plan/childItem.ts)); the next run searches
the source for it and takes only an item under the parent whose body holds it exactly. It opens
the body because Markdown's search indexes a bounded prefix that starts with the title.

A miss proves nothing by itself. Work's lists are paged and can be stale, and a file Markdown
cannot read or decode is listed as invalid with no body for a search to match, so it could be the
child. The run takes a miss as absence only when it read every page of the source and none lists
an invalid item; otherwise, or when two items carry the reference, the effect fails instead of
creating one or picking one, since either guess could duplicate a child or chain the wrong
dependency. An unclaimed task never looks, so a broken file elsewhere holds back only a recovery.

Nothing of a task is cut or changed to fit its source. Markdown refuses a file with a line that
reads as a merge conflict marker, so such a line of the task's text gets a backslash first, which
Markdown renders as the same text. Whether the source can store a child as written is judged at
the gate, while the owner can still edit the plan, by the source's own render through Work's
`canWriteMarkdownItem`, not by a copy of its rules in Factory: a copy misses cases, such as half a
surrogate pair, which plan validation accepts and JSON storage keeps, and a plan frozen with one
blocks every resume. A body past Work's bound is refused there too.

The children's deliveries are stored only once every child exists, under ids derived from the
parent and task, in one transaction that first checks the parent still awaits the effect, so a
parent cancelled meanwhile queues none. The Work items an effect wrote after a cancel stay, as the
server's other effects do.

## A parent runs one child at a time

Children of one parent share its branch and worktree, so they run in plan order, one at a time
(owner decision). The parent waits on one child and starts the next only once that child reports
its approval. It records each child that reported one (`approvedChildren`), so a resume starts
the next child rather than one that is done. A child runs a single item's stages with its
own limits and fingerprints but ends `approved` at record: the parent's one pull request carries
its work. Plan approval stored children as single items before the `child` kind existed, and a
single item opens its own pull request, so the store reads any delivery with a parent as a child
([`FactoryDeliveryStore.ts`](../../apps/server/src/fd/factory/persistence/FactoryDeliveryStore.ts)).
A child's record approves its task in the parent, where the next child, integrate and the pull
request read the approved commit. A child that blocks blocks alone: the parent keeps waiting for
it, and the owner resumes the child.

The worker starts a child under the parent's lock, and only while the parent still awaits that
start, so a cancelled parent starts none. The child's start commits before the parent stores the
result, so the child can run, even to its approval, before its parent waits for it: the parent
takes an approval stored by then as it takes the start, and the boot sweep takes a start a
restart kept from the parent, with that approval, rather than block on the lost effect.

A parent's cancel cancels its children, and by owner decision a child's own cancel cancels its
parent, so its siblings too; each stops what its threads run. Approved children are cancelled as
well, keeping their approval evidence: an approved child counts as active for the
one-delivery-per-item index, and with no pull request left to carry its work it would otherwise
hold its item forever. Each delivery's cancel is its own commit, so the boot
sweep completes a cancellation a restart cut short between a parent and its children before
anything else moves them.

A cancel's interrupts are sent after it commits, and a server that stops in between leaves its
agent working until core's restart recovery cuts the turn. With continue-after-restart on, core
then carries the turn on in a new run on the same thread
([`RestartContinuation.ts`](../../apps/server/src/orchestration-v2/RestartContinuation.ts)), which
the cancelled delivery never takes. Core skips only runs whose interrupt it recorded, and once
recovery has ended the run, an interrupt no longer records one. So Factory stops the
continuation itself: a run going live on a thread a Factory launch made (its id names the
delivery) is interrupted when that delivery is cancelled and the run carries on a turn Factory
sent, judged by the message that began the chain of continuations. The reactor checks as runs go
live, and the boot sweep checks the runs already live. The owner's own turns on such a thread
are theirs, and a launch still preparing its workspace is left to the late-launch interrupt, so a
cancelled launch still makes its branch and worktree. A delivery that is not cancelled awaits
its run's restart continuation instead, and blocks with `run_ended` only when none comes. The worker takes a parent's lock before a child's, never the other way:
a child's approval or cancel reaches its parent only once the child's step has released its lock
([`FactoryWorker.ts`](../../apps/server/src/fd/factory/FactoryWorker.ts)). An approval stored
while no server handed it on is handed on by the boot sweep, once, since the parent then waits for
its next child.

## Integrate verifies and reviews the whole branch afresh

After its last child's approval a parent verifies its worktree's HEAD into a receipt of its own,
never taking a child's: each child's receipt is for its own commit, and nothing else judges the
tasks together. A passing receipt launches a new reviewer thread on the shared worktree, never a
turn on a child's reviewer or an earlier integrate's, so the review starts from none of their
accounts. It reviews the branch from where it started (the parent's baseline) by every approved
task's criteria, numbered across the tasks in plan order, and its acceptance list has room for each
criterion of the largest plan (`FactoryIntegrateReview`), which a task's review does not. Its
submissions are judged like a review's, and taken only from the run the parent awaits, as a plan
is (see [one accepted review per round](#one-accepted-review-per-round-acted-on-when-the-run-ends)).

Integrate has no repair round (owner decision): a parent has no author thread of its own and its
children are approved, so a failed verify or a blocking review blocks the parent for its owner. A
passing review enters [record](#record-checks-the-worktree-again), as a task's does. A resume
verifies and reviews again, with a new reviewer, so whatever was committed meanwhile is judged
with the rest.

## Clients see a review's details as it was accepted

Snapshots are built on every read and never read evidence, so what clients see of a review's
findings, unverified criteria and missing evidence is projected once, when the review is accepted
([`review/details.ts`](../../apps/server/src/fd/factory/review/details.ts)), and stored beside its
summary: capped lists and truncated text, the rest counted. Blocks, the submit tool's reply and
the evidence file keep the summary without it. Reviews accepted before details existed have none,
and nothing backfills them. Stored state decodes with the contract's bounds, so they never shrink;
raising them makes older clients leave out the reviews that use the room.

## Repair rounds stop on limits and repeated failures

A failed verify or a blocking review becomes a repair turn on the author thread, then the branch is
settled and verified again. Each kind counts against its own limit, and every delivery keeps the
limits it started with, so changing the settings never moves a loop already running. A failure's
fingerprint hashes only the stage and the tree it failed on, and a project reviewer's is further
qualified by that reviewer's id, so two reviewers blocking the same tree are not one repeat. The same stage failing again on the
same tree in the current retry allowance stops the loop even with rounds left, since the last
round changed nothing that stage judges; a changed tree has a different fingerprint. The failure's
text is deliberately left out: log timings and reworded findings differ every run, so a hash of
them never repeated and loops ran to the round limit. Fingerprints persisted before this hashed
that text and never equal current ones, costing at most one extra round (see
[`fingerprint.ts`](../../apps/server/src/fd/factory/pipeline/fingerprint.ts)).

A resume's fresh allowance forgets rounds and fingerprints, so those alone let each resume of a
review blocked on an unchanged commit buy another round or two of the same review: one delivery ran
nine with `maxReviewRounds` at 2. A blocking review is therefore also compared with the same pass's
previous review, which the delivery keeps across resumes: the same head with the same criteria
unmet blocks `repeated_failure` at once.

Only the first review round runs on a fresh thread that never sees the author's account. After a
fix-review, the next round is a turn on the same reviewer thread with its previous findings and the
author's reply, labelled as claims to check against the code. Turns of later rounds and of
high-risk tasks raise the effort of the model the thread runs with, only to a value its options
offer and never below what was chosen
([`effort.ts`](../../apps/server/src/fd/factory/pipeline/effort.ts)).

Mechanical fix-commit turns use medium when offered, regardless of risk or round. Core persists
a turn's selection on its thread when the run starts, including a queued run, so sending medium
without a restoration baseline would silently lower later author and repair turns. Factory
records the pre-mechanical selection and the mechanical decision before dispatch in
[`FactoryTurnSelectionStore`](../../apps/server/src/fd/factory/persistence/FactoryTurnSelectionStore.ts)
and reuses them on retries. Later turns restore the normal selection before applying escalation,
only when durable run and selection history proves the temporary override was applied and the
owner has not chosen a different model or effort. Unrelated owner option changes survive; a
never-started turn does not claim to have changed effort. Equality with medium alone cannot
distinguish an override from an owner's deliberate choice. That history therefore survives core
compaction; inherited native effort is read before overriding it rather than guessed from catalog
defaults ([`FactoryThreadEffects.ts`](../../apps/server/src/fd/factory/FactoryThreadEffects.ts),
[`ProjectionMaintenance.ts`](../../apps/server/src/orchestration-v2/ProjectionMaintenance.ts)).

## An already-done item ends without a pull request

A single item's author may find the work already on its base and report that with
`factory_submit_done` instead of committing. The report stands only for an untouched branch: the
tool refuses a changed one, settle drops `no_new_commit` and treats a commit beside the report as
unrepairable, since Factory cannot tell which of the two stands. The review's verified criteria
then cite existing files, not changed ones. A passing review issues the merge's `close_out` with
the item set done; no record or PR stage runs, as there is nothing to publish. A refused report is
an ordinary fix-review round that drops it; a second refusal blocks `done_refused` before
`repair` would, since an unchanged branch repeats the first refusal's fingerprint and would read as
a repeated failure. A child never reports: its work is its parent's approved plan.

## Only the owner can finish some deliveries

Some items wait on the owner: a choice the item leaves open, an approval, an asset only they have.
Neither more rounds nor a fix-commit turn for a missing commit can settle that, so the asker says so
and the delivery blocks once, `owner_decision`, with the questions. An author calls
`factory_ask_owner` and ends its turn; its run's end blocks before the settle check. A reviewer
marks each such criterion `owner_decision`, and a blocking review whose only blocking reasons are
those criteria blocks instead of starting a repair round. The owner answers by replying in the
thread that asked, or in a comment on the item and Resume. The answer is the owner's own client
messages in that thread and the comments people left on the item after the block (never Work's or
Factory's posts), oldest first, kept with the questions as `ownerAnswer`, which leads every author
and reviewer prompt until a review is accepted. A reply in the thread resumes the delivery from the
reactor's `run.created`, and the run it started is the answer's turn: Factory awaits that run and
sends no turn of its own, so the asker never gets the answer twice. A Resume instead sends the
answer to the thread that asked as a turn. Either way the author goes on where it stopped, and a
reviewer judges again in a new round, without verify, when the worktree still holds the verified
commit it judged. An owner who committed instead gets the ordinary resume, verify first. A reply
Factory did not hear (its server was down) is still part of the answer at the next Resume.

## Record checks the worktree again

Record is the gate the server passes on its own. It reads the worktree again instead of trusting
the review's check: a review is accepted while the reviewer's run is still going, and nothing
stops a commit or an edit in the shared worktree before that run ends. HEAD and its tree must be
the ones the last receipt recorded, HEAD must be the commit the accepted review judged, and the
worktree must be clean. Otherwise nothing is written and the delivery blocks, naming both commits.
Numbered verify and review evidence is never overwritten, but a task has one current approval: a
later approval of the task replaces its `approval-<taskId>.json` and `lastReviewedSha`. A single
item is its delivery's one task, written in the transaction that inserts the delivery; a child's
task is its parent's task it was created for, and its approval goes to the child's evidence. A
parent's tasks hold its children's approvals, so after integrate it approves its whole branch
with no task of its own: `approval.json` in its evidence, which its pull request reads for the
commit to publish. See [`FactoryRecord.ts`](../../apps/server/src/fd/factory/FactoryRecord.ts).

## Stop waits for a stage boundary; cancel does not

Stop after step is a status, not an interruption. A `stopping` delivery takes every event a running
one does, so the turn or effect under way finishes, and it becomes `stopped` only where the engine
would begin verify, a review round, a repair round, record, the PR stage, the plan gate, a parent's
next child or the stage after its children, with that stage as its checkpoint
([`engine.ts`](../../apps/server/src/fd/factory/pipeline/engine.ts)).
Work inside a stage is not a boundary: the settle check and its fix-commit turn, the fallback plan
and review reads, a plan or review submission and its retry. A failure found first still blocks,
because a stopped delivery would hide it, and so does an empty plan. Stopped where a repair round
would begin, the failure's fingerprint is recorded but no round is spent, and the stage's attempt
is recorded as failed. Only a running delivery can stop; an approved one is already in the last
stage it runs, and a stopping child approved at record has no stage left to stop before.

Cancel ends a delivery whatever it awaits, and by owner decision interrupts what its agents are
working on, through the thread's own interrupt. Every thread the delivery records is asked, not
only the one whose run it awaits: a review blocked by its submissions awaits nothing while the
reviewer's turn goes on. So is every thread its stage attempts name that no role records any more:
a resume after such a block in integrate launches a new reviewer, and the blocked one's turn may
still run. Beyond the run it awaits, a thread's live run is interrupted only while it carries on a
turn Factory sent, judged as for a [restart's continuation](#a-parent-runs-one-child-at-a-time):
the owner may have taken the thread over, as they do an author thread while its pull request
waits for feedback. A launch or turn being started when the cancel lands reports a run the
cancelled delivery never takes, so the worker interrupts that run as well
([`FactoryWorker.ts`](../../apps/server/src/fd/factory/FactoryWorker.ts)). The verify command and
the PR action belong to the server and are not stopped; their results change nothing. The local
branch and commits stay; an end lane pushes the branch and then removes the worktree when it is
clean, idle and on the remote (`pushEnded`, `removeEndedWorktree` in
[`FactoryPullRequest.ts`](../../apps/server/src/fd/factory/FactoryPullRequest.ts)), the same for a
pull request closed without merging. A new delivery of the item works on a branch of its own (see
[one active delivery per item](#at-most-one-active-delivery-per-item)).

Both actions check the status and step under the delivery's lock, like a review submission. The
boot sweep keys on what a delivery awaits, not on its status: a stopping delivery whose run ended
while no server ran stops where the run's end leads it, as the live tail would have taken it there.

## Resume trusts only what it reads again

Resume is Looper's `--finish`. A `stopping` delivery just runs on. A stopped or blocked one is
judged under its step lock from what the resume reads at that moment: whether its threads still
exist, the settle check of its branch, HEAD and its tree, and its task's approval. A settled branch
is verified again even when the last receipt names the same commit, because a stop or block can
last any time and the command, settings or machine may have changed since; review follows by the
usual round rules, and the author gets no new turn. Only a delivery resuming the PR stage on
exactly its approved commit (the task's `lastReviewedSha`, with the last receipt's tree, on a
settled branch) opens its pull request without that. Any other unsettled branch gets one
fix-commit turn naming the checkpoint, an unrepairable one blocks, and a deleted thread the resume
would send a turn to blocks it again: a resume never launches a replacement for a thread the
delivery recorded. Only those threads count, the author's (or the one its unrecorded launch made)
and the reviewer's while a fix-review reply awaits its follow-up turn; a finished reviewer, or a
planner whose plan waits at the gate, is never sent anything again, and blocking on its deletion
would leave only cancel.
A resume that blocks keeps the checkpoint, so the next one still knows it stopped before `pr`.
An owner's answer is the exception to verifying again: see
[only the owner can finish some deliveries](#only-the-owner-can-finish-some-deliveries).

A delivery with no author recorded is not proof that no author ran. A launch can go through and its
result still be lost, to a failed run read or a restart, leaving a thread at work on the branch the
launch created. So the engine records the author launch when it issues it (`authorLaunch`), not
when its result arrives, and a resume issues that same launch again: the launch derives its
command, thread and message ids from the effect, and replaying them returns that thread, run and
worktree instead of starting a second author whose `worktree add -b` would collide with the branch.
The record cannot live in the block, which the next block replaces: a resume that blocked on the
deleted thread of that launch would otherwise forget it, and the one after would launch anew.

What the resume found decides what the replay does. If the launch's run had already ended, however
it ended, no end is coming to await, so once the thread is recorded its branch is settled and
verified as a resume settles a recorded author's. A run still going is awaited like any other, and
its failure after the resume blocks. A thread that launch made and the owner deleted since blocks
every resume, like any deleted thread of the delivery.

A parent that stopped or blocked while planning resumes into planning, never into authoring.
Stopped before the plan gate, it waits there again on the same plan, whether or not the planner's
thread still exists; planning again blocks on its deletion. Its planner launch is recorded
and replayed like an author's (`plannerLaunch`). A recorded planner gets one retry turn in a new
plan round, because a plan accepted before the block, from a run that failed after submitting,
must not stand in for what the resumed planner submits.
Once its plan is approved, a parent launches no thread until its children run, so its planner's
deletion does not hold it: a resume creates the children it lacks, keeping those recorded, or once
they exist starts the first that has not reported its approval, never creating one again. Past its
last child it integrates afresh (see [integrate](#integrate-verifies-and-reviews-the-whole-branch-afresh)).
Once its PR stage reported the thread its pull request is linked to, its last child's author's,
the parent records it (`pullRequestThread`) and resumes as a single item does on its author's
thread: a follow-through round's commits there were never judged by a child's settle check, so a
resume settles the branch first, with a fix-commit turn on that thread when it is repairable, and
the thread's deletion blocks it. Its resume check reads the branch whenever that thread is recorded.

By owner decision an explicit resume of a delivery started without a review grants a fresh retry
allowance: repair rounds, the fix-commit turn and failure fingerprints start over, while the limits
the delivery started with stay, and so do its receipts, reviews, stage attempts and approval. A
[reviewed delivery](#a-reviewed-delivery-runs-what-its-owner-reviewed) keeps its counts instead,
since what it may spend was approved for the whole delivery. The resumed stage gets a new attempt even
when its name has not changed: the reactor routes a run's end only to a thread's active attempt,
and the attempt the delivery stopped or blocked in has ended (see `recordAttempts` in
[`FactoryWorker.ts`](../../apps/server/src/fd/factory/FactoryWorker.ts)).

## The PR stage opens only the approved commit

An approved delivery other than a child is not at rest: it enters `pr` still `approved` and
becomes `pr_open` once the pull request is recorded. The engine takes only that result or the
effect's failure while approved, and the boot sweep blocks an approved delivery whose PR effect a
restart lost, as it does a running one; the action is never re-run on its own.

Factory passes the approved commit to `create_pr` as its expected commit. The stacked action then
refuses to start unless HEAD is that commit, and the push publishes that commit by its id rather
than HEAD: a commit made while the action runs stays local, and a remote branch the push would
rewind is refused. Without one, as for every other caller, the push publishes HEAD as it is when it
runs. [`FactoryPullRequest`](../../apps/server/src/fd/factory/FactoryPullRequest.ts) reads the
worktree again as its last step before the action, after the item read and
[the gate](#every-publication-passes-one-gate), and runs it only on the approved commit with a clean
tree. Afterwards it reads back the commit the branch's upstream holds, so a pull request on any other
commit is linked but never recorded as the delivery's.

Passing `threadId` to `GitWorkflowService.runStackedAction` does not link the pull request to the
thread; the stacked action's RPC handler in `ws.ts` does that afterwards. Factory calls the same
`linkCreatedPullRequest` itself, so the author thread shows the pull request as one it created.
A pull request step that reports no number and URL blocks rather than recording a pull request
Factory cannot name.

A parent opens the one pull request of its branch, for the commit its `approval.json` names, and
only while each child is approved for the commit its own task records. The body lists the whole
branch's verify and integrate review, then each child item in plan order with its key, title,
verified commit and review, read from Work as the parent's title is. A parent has no author thread,
so the pull request is linked to its last child's author. A child never reaches the PR stage, and
the PR stage refuses one.

Deliveries approved before the PR stage existed load without a pull request and stay `approved` at
`record`, awaiting nothing; nothing opens their pull request on its own.

## Every publication passes one gate

New branches are `feature/<key>-<slug>`, the fork's neutral prefix, with AI agent, model and provider
names left out of the slug. Work names them as well as Factory, and Work imports nothing of Factory,
so the names themselves are in [`publishedNames`](../../packages/shared/src/fd/publishedNames/index.ts).
A stored branch is never renamed, whatever its prefix. Titles are one short Conventional line,
`<type>(<scope>): <key> <summary>`, typed from the settled commits and kept to whole words
([`prBody.ts`](../../apps/server/src/fd/factory/prompts/prBody.ts)): a cut identifier or address names
something else, so a first word that cannot fit is refused rather than cut.

[`evaluatePublication`](../../apps/server/src/fd/factory/git/settle.ts) runs before every push and
pull request and reads what is about to go out, not what settle saw: the branch's prefix, every
commit of the delivery up to the approved one with its full message and identities, a hook's trailers
included, and the text ([`publishedText.ts`](../../apps/server/src/fd/factory/git/publishedText.ts)).
The commits are read by range up to the approved commit, because that is what the action pushes by
its id.

That range is not all that goes out. A delivery starts at the project's local HEAD, so its baseline
can sit on commits nobody pushed, and pushing the approved commit publishes them too. The gate
therefore also judges every other commit the destination lacks
([`readOutgoingCommits`](../../apps/server/src/fd/factory/git/branchFacts.ts)). This adds to the range
rather than replacing it: a delivery's own commit is refused even once pushed, while history the
destination holds from before the delivery is not judged, or no delivery could publish from a base
with one old commit that breaks these rules. The destination is asked with `ls-remote`, on the URLs
the push goes to, because a tracking ref says only what a fetch last saw: it can outlive its branch, a
rewrite of that branch or a change of URL, and a commit it vouched for would then go out unjudged. The
trap is that Git reports those URLs with its `insteadOf` and `pushInsteadOf` rewrites already applied,
rewrites a URL again whenever it is handed one, and reads its rules afresh for every command. Handed a
reported URL A, a read can reach B, through a chain of rules (an alias to A, A to B) or a rule added
after the push's URLs were read, while the push still reaches A. Checking first that a spelling
resolves to A binds nothing, since the next command reads the rules again. So each URL is read under a
spelling that only a rule made for that command rewrites, to that URL
([`pinUrl`](../../apps/server/src/vcs/GitVcsDriverCore.ts)): Git rewrites once, by the longest rule
that matches, and reads `GIT_CONFIG_*` after every config file, and no rule the repository has or
gains can be as long as a random spelling it never saw. The spelling names no remote either: a fetch
from a configured remote maps what it fetches through that remote's refspecs, which can move its
tracking refs or force-update a branch, and `--refmap=` drops them as well. A tip this repository
lacks could hold any commit it has, and without it every delivery would be refused once the remote's
main moved on, so its objects are fetched from that destination first, writing no ref
([`readOutgoingCommits`](../../apps/server/src/fd/factory/git/branchFacts.ts)). When the destination
cannot be read that way, or the push names none, the gate refuses rather than guess.

The branch's own name is not always the one that goes out. Git's driver publishes `feature/x` as `x`
once a remote is called `feature`, and a branch aliasing its upstream's head (`feature/x` tracking
`my-org/feature`'s `x`) as that head, so the gate also judges the remote branch the push lands on, by
the branch's rules. That name is the driver's own answer, `resolvePushTarget` over the decision
`pushCurrentBranch` makes, not a copy of it here, and the stacked action is bound to it together with
the push URLs the gate read the destination at: a remote's name says nothing of those, since an edited
push URL or rewrite rule keeps it. The push reads them again and refuses before writing anything when it
would land elsewhere. Reading again only narrows the gap, since Git reads its settings anew as the push
runs, so the push also goes to those URLs and no others: for that command alone, its remote's URL lists
are cleared and set to spellings that only rules made for them rewrite, as the reads are pinned
(`pinRemote` in [`GitVcsDriverCore.ts`](../../apps/server/src/vcs/GitVcsDriverCore.ts)). The remote
keeps its name and every other setting, so hooks, credentials, proxies and tracking refs behave as for
any push. Clearing a list takes Git 2.46, so Git is first asked where such a push would go, with
stand-ins for the URLs, and one that answers otherwise is refused before anything is pushed, with the
reason `push_target_unpinnable`: that Git cannot be held to the URLs, which says nothing of where they
lead. After the push the target is read once more: one that moved while the push ran is no longer what
the gate judged, so the action stops there, before its pull request, with the commit only where the
gate judged. That refusal and the one before writing carry the reason `push_target_changed`. Factory
reports each reason as a refusal of its own, naming what changed or the Git to update, and what to do,
while any other Git failure keeps its text hidden. Reading the saved head after `create_pr` is too late
for this, since the branch is published by then. Another name that keeps to the rules, as an alias can,
publishes; the pull request's saved head is then held to it.

A refusal names the part, the rule and what to do, never the text that broke it, and Factory changes no
commit, name or text to get past it. It publishes nothing, but for a destination that moved while the
push ran, which the push reached only where the gate judged. A human `Co-authored-by`, `Signed-off-by`
or task reference is not attribution. Name rules are the ones settle applies to commits, so an
everyday word stays usable: a database cursor is not the Cursor editor, and "Co-authored-by: Cursor"
is refused. An author or committer names one party, so the bar differs there
([`identityIsAiTool`](../../apps/server/src/fd/factory/git/publishedText.ts)): "Cursor" and "AI
Assistant" are refused as identities while "Ada Cursor" and "Ai Nguyen" are people. A credit line
is judged by who it names too, so `Co-authored-by: Ai Nguyen` and `Signed-off-by: Ada Cursor` pass
where `Co-authored-by: AI Assistant` and `Co-authored-by: Ada Lovelace and Cursor` do not. A key that
credits the idea or the report, `Suggested-by` or `Reported-by`, credits a party as much as one for
the work, so `Suggested-by: Cursor` is refused like `Helped-by: Cursor`. It is read as Git reads it: a
key can have spaces before its colon, and a trailer continues on the indented lines after it, so a
line ending in the key can hold the credit on the next. Every party counts, including
whoever follows the first address, and another credit key inside a credit starts a credit of its own:
Git takes `Co-authored-by: Cursor` indented under a sign-off as more of that sign-off, where it would
otherwise pass as part of a person's name. A bare address is one party whole, since
`ada+cursor@example.com` is one person's mailbox. A slug is judged from the title it came from as
well, because lowercasing erases what tells "made with Cursor" from an everyday cursor. No list names
every tool; extend it in `publishedNames`.

Nothing is grandfathered (owner decision). A follow-through push on a recorded pull request passes
the same gate, so a legacy pull request on `work/...` gets no push and no new pull request and blocks
with its branch, link and commits as they were; the way forward is a new delivery. A push publishes
no text, so its gate reads what the pull request says on its host rather than rendering a title,
under the same rules and the item's key as read from Work, with its head held to the remote branch
the push lands on, so the push reaches that pull request. That also keeps a resume honest: a block
over a saved title stays until the title complies. A read of either that fails refuses the push,
since nothing then shows the pull request complies, so a follow-through push needs the item to be
readable, as an opening does. The branch and the remote branch are judged first, so a branch that
cannot publish costs neither read.

After `create_pr` the stage reads back what the host saved through `PullRequestService.detail`, which
alone carries a body, past its cache. A pull request the action created must hold exactly what was
sent, modulo line endings and surrounding space; one already open was written by someone else and
answers only to the rules. It is published by then, so a mismatch or failed read is reported on
`pr.opened` as `publicationFailure`: the delivery records it, so its merge or close is taken and a
resume pushes to it rather than opening another, and blocks without starting a watch. Nothing is
edited on the host, and a host the pull request service cannot read blocks here on every delivery.

## A merge verifies on the base's latest changes

Before an automatic merge, [`FactoryPullRequest`](../../apps/server/src/fd/factory/FactoryPullRequest.ts)
fetches the base and asks whether the approved commit already holds it. When it does not, the
delivery enters `refresh`: Factory merges the base into the branch (a merge commit, never a rebase,
so the reviewed commit stays in the pull request), runs verify on it and records it without a new
review. [`FactoryRecord`](../../apps/server/src/fd/factory/FactoryRecord.ts) accepts that unreviewed
HEAD only while `refresh` is set and only when its parents are exactly the last approved commit
and the base it merged. The base can move again while a refresh verifies (the merge lock does not
cover it), so a second refresh builds on the first one's approved merge, not the reviewed commit.
Any other new commit is still refused. A base Factory cannot read blocks rather
than merging unchecked. Projects without a verify command skip the check and merge as before.

A delivery across several repositories checks every open pull request's base before asking the
host for any, and one refresh brings each moved base into its repository, then verifies the
workspace once. It is all or nothing: a base that conflicts, as Git reads it or as the host
reports a pull request, starts one conflict round listing files under their repositories and
refreshes none, and a refresh merge that fails puts the
repositories merged before it back at their approved commits. Record accepts each moved
repository's merge of its approved commit and every other one unchanged. Once one of its pull
requests merged, the bases are not checked again: what moved them is the delivery's own work.

`FactoryWorker` runs merges of one project under a per-project lock, so the second merge's base
check sees the first one's merge. The lock is in-process: one server owns a project's deliveries.

## Follow-through reads the link core's sync stores

Factory merges only when the delivery's pipeline has Merge set to Automatic, and it never asks the
host about its pull request. It learns of a merge or close from the snapshot core's
[pull request sync](../../apps/server/src/orchestration-v2/PullRequestSyncReactor.ts) commits as
`thread.pull-request-link-updated`, on the thread the PR stage linked the pull request to: the
author's, or a parent's last child's author's. Merge notifications are not enough, since they
cover only merges run through the app, while the snapshot covers those and a merge on the host
alike. The event must name the delivery's pull request by number and URL; the same pull request
linked to another thread, or another on the author's, changes nothing. It is taken whatever a
[follow-through round](#follow-through-rounds-are-cores-watch-wakes) is doing, blocked and stopped
included: a round that went on would publish to a pull request that no longer takes its work. The
boot sweep reads that link from the projection for each delivery that recorded an open pull
request, for the reason the tail starts where it does (see
[the reactor tail](#the-reactor-tail-starts-at-the-sweeps-position)).

The trap is settlement. Core's sync stops reading the links of settled threads. Auto-settlement
leaves a thread with an open link alone, but its owner can settle it by hand, and a pull request
merged on the host after that reaches Factory only once the thread is unsettled, or a merge
through the app requests a sync. Factory does not keep its threads from being settled; that would
be a policy over the owner's threads.

A merge is closed out as a worker effect, while the delivery stays `pr_open`
([`FactoryPullRequest.ts`](../../apps/server/src/fd/factory/FactoryPullRequest.ts)): each child
item in plan order, then the delivery's own, is handed to Work, which holds it for the owner and
says whether its source closes on merge; only then is it set done, through Work under a Factory
actor. That write carries no revision: the delivery's own comments move a Markdown item's while it
runs. The hold is written inside this effect, before `done` is stored, because the effect is
durable and a write after the delivery's last step would land on an item just closed. A cancelled
delivery tells Work from its own step instead, children included, after that step's transaction;
a crash between the two loses that one hold. Then the worktree is removed through `GitWorkflowService.removeWorktree` from the project's checkout. The
branch stays. A failed close-out, or one a restart lost, blocks the delivery rather than end it
done with its items unchanged (a failed removal only logs: it never blocks the close-out), and a resume runs all of it again. So each item is read first and
one already done is left alone: a retry must not set done twice, which Jira refuses when no
transition leads from Done to Done, and a Markdown write would restamp. Work keeps its reads for
15 seconds, and only its own writes move that cache on, not a change made in the tracker, so the
close-out refreshes Work before it reads: a done it remembered must not stand in for an item
reopened since, or for one its source can no longer read in full, which is never taken as done.

Removing the worktree is the one step that destroys anything. A merged and a cancelled delivery
share one rule (`removeEndedWorktree`, owner decision): unattended cancels and redeliveries must
not fill the disk, so a worktree goes once nothing in it is lost. A cancel's removal runs on its
push lane after the push, and again after each run end on a thread its family launched, because
the interrupts it sends end those runs later. A child's end removes nothing: its parent's covers
the worktree they share. The item writes can take long and run outside the delivery's lock, so a
cancel can be accepted meanwhile; the close-out's removal therefore runs under the lock, only while
the delivery still awaits that very close-out, and the result is stored in the same hold
([`FactoryWorker.ts`](../../apps/server/src/fd/factory/FactoryWorker.ts)). Items a close-out set
before the cancel stay set, as other effects' writes do. The worktree stays when a commit up to its
head is missing from its branch on the remote (asked of the remote, as the push gate does, not of
a tracking ref), when it has changes, when it is the project's checkout, and when a thread works in
it: a run, run activity or
background tasks in it, the rule core's checkout coordination applies, which covers only shared
checkouts and branch changes. A thread works in its worktree, in the repositories it is bound to,
or else in its project's root, which can be the delivery's worktree or a folder inside it. Settled
threads count too: a thread settles with a background command such as a dev server still
running, and its provider stops only when core's detach effect runs. A pull request watch counts
as background work, as it does for core, so a watch still on a thread keeps the worktree; the
removal therefore first ends the watch the PR stage started on the merged pull request, as core's
watch would end on its next pass, and any other watch still keeps it. Git's
own refusal covers only uncommitted changes, not an owner's turn that has written nothing yet. A
turn starting between that check and the removal is not excluded; nothing in core leases a
delivery's worktree.

The delivery records how its pull request left `open` (`pullRequest.outcome`), so a report of
either arriving later is inert, and a close's cancel is told apart from the owner's: only the close
announces itself on the item. A closed parent cancels as an owner's cancel does, so its approved
children are cancelled with their approvals kept; a merged parent's approved children are done
once it is.

## Follow-through rounds are core's watch wakes

Factory sends no turn for pull request feedback and never asks the host about it. The PR stage
starts core's watch on its pull request on the thread it linked the pull request to: a single
item's author thread, or for a parent, which has no author thread, its last child's author thread,
which the parent records (`pullRequestThread`). Core's
[watch reactor](../../apps/server/src/orchestration-v2/PullRequestWatchReactor.ts) queues a wake
message there for failed checks, new comments or a conflict. Factory adopts that wake's run as a
follow-through round, then settles, verifies, reviews and records the branch as after any author
turn. A parent's round settles on the parent's own baseline and worktree, with any fix-commit turn
on that thread, and has a new integrate reviewer judge the whole branch, with no repair round, as
its integrate does. By owner decision a round that left HEAD where it was is verified, reviewed and
recorded too; its rounds, limits and fingerprints keep counting for the task.

The trap is where a parent's wakes are sent. A thread a Factory launch made names the delivery
whose launch made it in its id ([`launchThreadId`](../../apps/server/src/fd/factory/FactoryThreadEffects.ts)),
so the last child's author thread, where a parent's wakes arrive, names the child. The child opens
no pull request and is approved by then: a wake stepped into it changes nothing, so the round never
starts, and the approved child's stored state must not change either. The reactor therefore sends a
wake on a child's thread to the child's parent, the delivery that owns the pull request, never to
the one the thread id names, and the parent takes it only on the thread it recorded, so a wake on
an earlier child's thread changes nothing. The round's run end needs no such routing, since the
parent's stage attempt names that thread and run and the child's attempts have all finished; the
worker sends a deletion of that thread to the parent too, since only the child records it.
Recovery and cancels follow the same rule. The boot sweep sends the wakes it finds on that thread
to the parent. The approved child's cancel is never what stops a parent's round there: a
cancelled parent interrupts its rounds' runs on that thread itself, and a run that goes live there later is judged
for the parent that follows the thread before the child whose launch made it.

A wake is identified by its command, not its text: the run's command receipt is a
`thread.pull-request-watch.sync`, and the link that command updated names the pull request
([`FactoryReactor.ts`](../../apps/server/src/fd/factory/FactoryReactor.ts)). What it reports is
read from what that command committed, too. A command that ended the watch is the watch's end:
core could not read the pull request, it closed, or core stopped after too many comment-only
updates. No feedback reaches the delivery after that, so it blocks where it would wait on the pull
request, and Factory never starts that watch again on its own, which would defeat core's limits; a
resume is the owner watching it again. A notification of completed work reports only passing
checks, which is no round. Everything else is feedback. The owner's own turns on the thread are
no wake, so they start no round.

Two reports never become a wake, managed or not: that no check ever reported, and a conflict while
the delivery's own conflict round is merging the base. The gate answers them as `handled`
([`FactoryActivity.handlesWake`](../../apps/server/src/fd/factory/FactoryActivity.ts)), and the
reactor records them as told without a run. Declining them instead would present them again on every
pass. A conflict outside such a round still wakes the author, since nothing else would resolve it,
and a push moves the head, so a conflict the round left is reported then.

Every wake of the pull request on that thread after the delivery's first watch command is the
delivery's, whatever it reports, and is taken once, by its run: core runs it there whatever
Factory does, so a cancel stops it as Factory's turn, the last comment-limit wake included. The
position of that first command is stored and never moves. Moving it to each later
watch command passed over wakes committed while a PR stage started the watch again but stepped
after it, since their steps wait for the lock that stage holds. Feedback that comes while the
delivery runs a stage or waits on its owner waits, and is adopted before the delivery next judges
the branch after an author turn (a wake queued behind that turn would otherwise work while verify
and review read the branch), or else once its pull request is open again; a stop the owner asked
for still holds. A commit such a wake lands during verify or review is still refused by the receipt
and review checks. The boot sweep reads that thread's log after the first command, for any
delivery that follows its pull request, to find the wakes that came while no server ran
Factory. A wake can end before the step that adopts it is stored, when no stage attempt named its
thread for its end to reach, so the worker reads whether an adopted run has ended right after
storing the step.

A round publishes with a push of the approved commit by its id, never `create_pr` again: the
stacked action opens a new pull request when the branch has no open one, so a pull request merged
or closed before core's sync stored it would get a second. A pull request the PR stage published
but could not watch, as on a thread its owner settled, is recorded before the delivery blocks, so
its merge or close is taken and a resume pushes to it rather than opening another.

The PR stage decides about the watch from what core committed, not from what Factory has stepped
so far ([`FactoryPullRequest.ts`](../../apps/server/src/fd/factory/FactoryPullRequest.ts)). It
reads the pull request's watch first; while one is on it starts none and follows that one. With
none on, it reads the wakes committed on that thread since the delivery's first watch
command, and an end of the watch among them that the delivery has not taken means it starts none
either: core can end only a watch that is on, so nothing ends between that read and the command,
and a watch core ended is never recreated to wake the agent again before Factory hears of the end.
The stage then stores its result and steps those wakes in order under the same lock, so one
committed before its command is taken at once, the end included, which blocks the delivery.

Which watch is Factory's is read from durable records, never from reads around the command, so a
result lost to a restart loses nothing. The watch command's id derives from the delivery and the
effect, so its receipt is found again, and its stored event shows the watch afterwards. Core starts
a watch only in such a `thread.pull-request-synced` event, stamped with the command's time, so the
command started the watch when its start is that time and no earlier event of that type shows it,
however close the owner's own watch command came. Compaction keeps only each thread's newest
whole-thread event, so those events can go: a command whose event is gone proves nothing and starts
no watch of Factory's, and the watch the delivery already holds, judged while the events were
there, stays Factory's. Only Factory's watch is ever ended.

Such a result is recovered from those records, at boot and again by every resume before it is
decided ([`FactoryWorker.recoverPullRequest`](../../apps/server/src/fd/factory/FactoryWorker.ts)).
Blocking alone is not enough: a resume clears the block, which is then all that says a PR stage
ran, so a cancel after it never released the watch, and an integrate after it asked `create_pr`
again, which opens a second pull request once the first has closed. Core accepting the stage's
watch command proves the stage published and linked its pull request, since the command runs only
after that; which pull request is read apart from whose watch is on it, from the event the command
committed: the link a watch it started is on, else the one link watched then, narrowed when the
thread watches several to the link the stage's own link command added. The delivery records that
pull request, the thread and the watch (Factory's only if the command started it), stays blocked,
and takes the pull request's merge or close if it left `open`. A resume then pushes to it. When the
records prove a publish but name no pull request, the resume is refused, and when they cannot be
read it fails, both changing nothing; a cancel still works, releasing the watch from the block.

A cancel marks the watch for release in the step that stores it, as does a close's cancel, once a
PR stage ran or may have run. The worker then ends Factory's watch with core's
`thread.pull-request-watch.sync` naming the watch's start and carrying no wake, which core applies
under the thread's lock only while that watch is on, so a watch the owner put in its place stays. A
refusal is told from a failure by reading the link again: Factory's watch still on means the command
failed, and the release stays marked for the next boot sweep, cancelled deliveries included. The
release then steps where Factory's watch ended, on which pull request, and every wake committed
since the first watch command. A cancelled delivery takes as its own only the wakes that watch
sent, named by the pull request and the watch's start on the link their sync updated, and the end
that removed it, at the link update the release recorded, only so their runs are stopped: a running
one at once, a queued one as it starts, and the owner's own turns never. The pull request counts
as much as the start: core stamps a watch with its command's millisecond, so a watch on another
pull request of the thread can start at the same moment, and the release names Factory's even when
the PR stage's result was lost before the delivery recorded it. A parent whose lost result no
boot recovered has no thread recorded either, so the release reads it from the watch command's
record, and the parent records it with where the watch ended: the wakes there are then its own to
stop. Ending a merged pull request's
watch at close-out is conditional on the watch read the same way, on the thread the PR stage linked
it to.

## Each transition posts one Work comment, from the step that stored it

A delivery's move into blocked, waiting, approved or pr_open, or into cancelled because its pull
request closed without merging, posts one comment on its item through
`WorkService.addComment`, so GitHub, Jira and Markdown sources show what needs the owner
([`comments.ts`](../../apps/server/src/fd/factory/pipeline/comments.ts) decides which and renders
it). The comment is recorded in the transaction that stores the transition, then queued, and
posting never changes the delivery: a failed post is logged, and the next transition comments
again. The poster is a Factory actor, not an agent's, so Work adds no attribution trailer. The text
is a fixed template; a fact that would name an AI tool, carry attribution or mention someone is
dropped, and the block reason's fixed text stays.

The trap is idempotence. Work replays a `clientRequestId` from memory, for a day, so the id cannot
stop a second post after a restart, and no source drops a repeated comment by itself. Factory
therefore never derives a comment from a status it reads back, only from the step that stored the
transition: a boot sweep that caught up on blocked deliveries would post again after every restart.
Each comment is claimed before its post and finished when the post returns, with nothing
interrupting the two, so a stopping server finishes a post it began. The boot sweep posts the
comments nobody claimed, which a process that stopped with them still queued leaves behind. A
comment claimed and never finished belongs to a process that died mid-post, so it may or may not
have reached the source. Every posted comment therefore ends with a reference naming its delivery
and number, and the sweep looks for that reference through the item's whole comment history with
`WorkService.findComment`: found, the comment is finished; missing, it is posted. The item's
ordinary read cannot answer this, since Work bounds it to 50 comments (Markdown keeps the oldest).
A lookup that fails leaves the comment unfinished for the next boot, never posted on a guess. The
reference also tells a later block apart from an earlier one with the same text
([`FactoryWorkComments.ts`](../../apps/server/src/fd/factory/FactoryWorkComments.ts)).

## The project assistant admits a managed root's work

Once the project assistant claims a root delivery, that root's whole family shares one of the
environment's two slots ([`handoffScheduler.ts`](../../apps/server/src/fd/assistant/handoffScheduler.ts)).
Factory imports nothing of the assistant; it asks the
[`FactoryAdmission`](../../apps/server/src/fd/factory/FactoryAdmission.ts) port, whose default
manages nothing, so a delivery nobody claimed runs as it always did. The trap is that work reaches a
family's threads by several unrelated routes. Any route the rules below miss runs uncounted.

### Every route into a family passes one gate

Factory's effects ask `FactoryAdmission.enter` in the worker. A close-out is exempt, because it
finishes a merged delivery and is what lets its slot go. Automatic turns ask
[`AutomaticTurnGate`](../../apps/server/src/orchestration-v2/AutomaticTurnGate.ts) in their
producers, not in the orchestrator: by the time a command reaches the orchestrator its cause is gone,
and only the producer knows how the turn comes back if it cannot run now. The gate is installable and
consults wait until Factory installs it, so no turn runs ungoverned during startup.

A new upstream producer of automatic turns must join this table, presenting one turn under one
message id across its retries and naming its restart source:

| Producer                                                                                                      | Turn                   | Seam    | Comes back through                                                                         |
| ------------------------------------------------------------------------------------------------------------- | ---------------------- | ------- | ------------------------------------------------------------------------------------------ |
| [`PullRequestWatchReactor`](../../apps/server/src/orchestration-v2/PullRequestWatchReactor.ts)                | `pull_request_wake`    | `admit` | The watch sweep asks again                                                                 |
| [`RestartContinuation`](../../apps/server/src/orchestration-v2/RestartContinuation.ts)                        | `restart_continuation` | `admit` | Never waits. An undecided consult fails the outbox effect, whose last attempt declines     |
| [`UsageLimitRecoveryWorker`](../../apps/server/src/orchestration-v2/UsageLimitRecoveryWorker.ts)              | `usage_limit_resume`   | `admit` | The next sweep; a decline is disarmed so the sweep stops asking                            |
| [`DelegatedTaskQuestionReactor`](../../apps/server/src/orchestration-v2/DelegatedTaskQuestionReactor.ts)      | `delegated_question`   | `admit` | The demand, redelivered through the reactor; the request stays pending in the child thread |
| [`ProviderContinuationService`](../../apps/server/src/orchestration-v2/ProviderContinuationService.ts), offer | `delegated_completion` | `admit` | The demand, re-offered on the shared queue, and core's boot recovery of delegated tasks    |
| [`EffectWorker`](../../apps/server/src/orchestration-v2/EffectWorker.ts), completion steer                    | `delegated_completion` | `admit` | The same two; both converge on one run because the delivery's message id is fixed          |
| `ProviderContinuationService`, native wake                                                                    | `background_wake`      | `hand`  | None. Its output exists only in provider memory, so a restart records it as lost           |

`hand` differs from `admit` because a native wake cannot be asked for again: the gate keeps the
dispatch to run at the demand's grant. A steer follow-up with no delegated completion is deliberately
not gated, since its message comes from the owner or from an agent outside the family.

### Provenance is exact, and families are structural

A family is a structure, not a guess: the threads a delivery's launch made, and every thread whose
lineage leads to one, at most eight levels deep. A deeper walk fails like a failed read. Threads
delegated from elsewhere are not in it. An automatic turn whose family cannot be read fails its
consult only while some root is or was managed (`FactoryAdmission.managesAny`): with none, no managed
family can hold its thread, and an ordinary continuation must not be dropped over a read it does not need.

Each turn or run on a family thread has one class, decided from its exact cause
([`FactoryOwnership.ts`](../../apps/server/src/fd/factory/FactoryOwnership.ts)) and recorded on first
decision, so a turn presented again keeps its class:

- `factory`: the root's own work, by Factory's message, its own pull request's wake, or a run it
  delegated or continued.
- `explicit`: someone started it on purpose, as the owner, a schedule, or an agent outside every
  managed family. It runs inline and is never counted, or owner work would queue behind the slot.
- `unknown`: nothing shows which. It is treated as the delivery's, with a notice saying so.

Neighbouring runs and timestamps never decide a class: an owner's turn can sit between two of
Factory's on one thread. A native wake's class is exhaustive over the runs on its provider thread,
because background work there can only have been started by one of them. All Factory's for this root
is `factory`, all explicit is `explicit`, and anything else is `unknown`.

### Ending is fenced, and retirement compares

A root's management is `never`, `active`, `ending` or `retired`, and only moves forward. A row is
written before any thread of the root can exist and is never deleted, because no row means `never`,
and a formerly managed root's late work must not read as unmanaged.

Retirement has to be linearized against admission, since a turn can be admitted at the moment the
delivery is seen to end. So every transaction that creates ownership requires the root `active`, and
inserts or requires a slot row. The first observation of `done` or `cancelled` fences the root to
`ending` (Factory's terminal states are final, so a fence never needs reverting), after which
ownership only decreases. `retireAttempt` then commits only on a terminal, quiescent observation
while no slot row and no admission row exists, and never deletes one. Otherwise only the fence
stands and a later pass tries again. In the retiring transaction, waiting follow-ups become
dispositions, each with one notice, and the assignment moves to its end; a late arrival afterwards
finds the disposition and adds nothing. A root that never got a delivery row retires through
`retirePreDelivery`, which is exact about the claim or parked shape it removes.

### Agent tools on managed threads are refused by class

MCP credentials belong to a provider session on a thread, not to a run, so a tool call cannot be told
apart from one made during the owner's own turn on that thread. A run such a call started would also
escape the slot. So a caller is governed by the thread's family root, whichever run is active, once
that root has any management; other threads, outside clients and never-managed deliveries are
unchanged.

[`callerTools.ts`](../../apps/server/src/fd/assistant/callerTools.ts) gives every published
tool a class, by exact name, and a name it does not list is refused. A new tool must join it:
[`registration.test.ts`](../../apps/server/src/mcp/toolkits/worktree/registration.test.ts) fails on a
published tool with no class.

- `refuse`: tools that start, message, schedule, hand off or watch work, and every `assistant_*` name.
- `allow`: tools that read, or change nothing that starts a run.
- `delegate`: `delegate_task`, the counted route. Under an `active` root's held slot it bumps the
  slot's `entry_seq` and writes a dispatching row around the handler, marked dispatched once the
  handler ends, however it ends. It never takes a slot of its own. A reserved or missing slot refuses
  it, and so does an `ending` or `retired` root.
- `respond_live`: `t3_pending_request_respond`, allowed for `active` and `ending` roots under a held
  slot, only for a pending live `user_input` on a non-terminal `factory` or `unknown` run of the
  family, and never for a `retired` root or a message-capable request. `ending` is allowed so that a
  run waiting on an answer can drain and let its root retire.

The answer rule rests on a request's response capability being immutable in the direction that
matters: it is fixed when the adapter creates the request, and afterwards can only become
`not_resumable`, which core refuses before any event. A request screened as `live` therefore either
continues that provider request or is refused; it can never turn into a `message` answer, which
would create a run. Reading the capability without a lock is safe only because of this, so a future
adapter that upgrades a request to `message` would break the rule.

### One grant is one quantum

A slot is one grant of work, not a lease on the family. A held root admits its own Factory effects,
continuations of its `factory` runs cut mid-turn, question wakes from a `factory` run, and
delegations. It does not admit pull request wakes, native wakes, delegated completions or usage-limit
resumes, which wait for a grant of their own after release. Otherwise a family could hold its slot
forever on follow-ups alone, which is the starvation capacity exists to prevent. `unknown` work never
uses the held slot's allowance, and a continuation of a run that had already settled always declines,
since core delivers its note with the next run. Owner actions landing while a slot is held or
reserved run in that holding. Each grant consumes the candidate's turn, and re-entry takes a fresh
position.

### Admission rows and release

An admission commits its `entry_seq` bump or slot insert together with a dispatching row, and the
row turns dispatched only after what it admitted has returned, by which time any run it created is
visible. The release pass reads `entry_seq`, then the root's rows, then Factory's activity, and
deletes the slot by compare-and-delete on that `entry_seq`, only for a parked or terminal family with
nothing busy, deferred or unknown. That is what closes the race: an admission before the first read
is still dispatching or visible as busy, one during the pass moved `entry_seq`, and one after it finds
no slot and goes through the fair order. A dead instance's dispatching row counts as dispatched. A
queued or missing delivery is neither parked nor terminal, so a claim before its first start leaves
only through `parkPreStart` or `retirePreDelivery`.

### Activity reads are strict

[`FactoryActivity`](../../apps/server/src/fd/factory/FactoryActivity.ts) answers "may this slot go?",
so any failed read reports `unknown`, never idle: a projection, record or outbox failure keeps the
slot, with a notice. A lenient read would free a slot under a run still working, and nothing would
notice. It writes nothing. Owner-started runs are excluded, so an owner's long turn does not hold
capacity.

### Native retries have no callback to lean on

A native offer's `dispatchIfCurrent` and `clearIfCurrent` are optional, and Claude's carries neither,
so no failure path may assume them. An undecided consult re-offers the request through
`ProviderContinuationService`'s capped backoff under its pre-allocated message id, and calls neither.
A dropped offer without `clearIfCurrent` clears nothing, and its disposition records the adapter
clear as `unavailable`. That is safe: by exhaustion, every later wake on that provider thread is
`factory` or `unknown`, and is declined too.

### Deferral recovers across two stores

A deferred effect is recorded twice: as a demand in the assistant's tables and as `admissionWait` in
Factory's state, with no shared transaction. The demand commits first, so a crash between them leaves
an awaited effect with a demand and no mark. Factory's boot sweep treats an awaited effect with no job
as lost, so it first asks `deferredDemand` and re-marks one that was deferred. A lost effect safe to
repeat (`isRepeatableEffect` in [`state.ts`](../../apps/server/src/fd/factory/pipeline/state.ts):
the settle check, the verify command, the fallback reads, and the merge, which reads each pull
request first and asks only at the approved head) is issued again as the same effect, so it counts
once and a later restart repeats it again; any other blocks, and a deferral read that fails
reads as not deferred, so it blocks rather than running twice. Each tick also repairs the
other way, through `ensureDeferred` and `ensureEffectDemand`: a lost mark is written again, a marked
effect with no demand gets one, and a demand for an effect no longer awaited is dropped with a notice
naming Resume. The drop and the grant compare the effect and position they checked, because one
delivery's demand row is rewritten in place when a later effect comes to wait.

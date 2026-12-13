# Factory

Factory delivers a [Work](./work.md) item for you. A delivery runs an author agent on a new
branch and worktree, verifies its commits by running the project's verify command on the server,
has a reviewer agent on a fresh, separate thread check the verified commit, and sends failed
checks or blocking findings back to the author as repair rounds. A reviewer cannot wait for you,
so an approval its checks ask for is declined at once and the check goes on without it. A repeated
failure on the same tree ends the repairs early. Once a commit passes verify and review, Factory records its
approval and opens one pull request for the branch. If the host answers with a server error or
not at all, Factory tries three more times over about a minute and a half before the delivery
blocks; a refusal, such as a missing sign-in, blocks it at once. Merging it is up to you, unless the
project's pipeline has **Merge** set to **Automatic**.

In the thread list, a delivery keeps one row, its author's thread. Its reviewer threads sit under
that row: open them from the count on it, and each says which review it was, how it ended,
and of which commit. The group stays open while one of its threads is open or waits on
you. Search and the command palette still list them on their own, with the same label. A
finished delivery groups while any of its threads is outside Settled, and so do the most recent
settled ones; older ones keep a row per thread.

## Before you start

A delivery cannot start until the project has a verify command and a model for its author. With
no verify command saved, a delivery verifies with the project's own `verify`, `check` or `test`
script, in that order, read each time verify runs; a saved command always wins. A project that
lacks either is asked for it where you start: **Start** on an item shows the missing fields under
its **Deliver** choice, and **Save and deliver** saves them and starts the delivery. Nothing is
saved until you choose it. A connection that may not change settings sees what is missing and a
link to the settings instead. Everything else is in the project's settings, under **Factory**;
**Open Factory settings** on the Factory view goes straight there, and so does the one an item's
Factory section shows once a delivery is blocked or Deliver was refused for missing setup.
On web and desktop, links at the top jump to each block, and **Advanced** holds each role's model
options, the verify timeout, blocking severities and high-risk effort. It opens by itself when any
of those differs from its default or needs fixing:

- **Verify command** runs in the delivery's worktree after each change, on the environment that
  owns the project. It decides whether the work passes, so use the command that runs your checks,
  such as your test script. Left empty, the field names the project's own script it runs, if
  any. It must leave the checkout as it found it: a run that commits or
  changes files is refused and the delivery blocks.
- **Setup command** runs in the prepared delivery worktree before the first author turn of a
  single item or each child of a parent. Use it for what the author needs first, such as
  installing dependencies. Left empty, a project with one package manager's lockfile installs
  from it (for example `npm ci` beside `package-lock.json`, `pnpm install --frozen-lockfile` beside
  `pnpm-lock.yaml`); the empty field shows that command. A project with no lockfile, or with
  lockfiles of several package managers, runs no setup until you enter one. It uses the verify
  timeout. A nonzero exit, signal, timeout or failure to start blocks the delivery before that
  turn; fix the problem and **Resume** to retry.
  It does not run for planning, review, repairs or pull request feedback rounds. Setup logs stay
  with the delivery's evidence under T3 home; setup does not produce a verify receipt.
- **Main check** is optional. When set, after a delivery's pull request merges and its item closes
  out, the server runs it on the base branch's latest commit, in a fresh worktree it removes
  afterwards, after the setup command when there is one. It uses the verify timeout, and its log
  stays under T3 home. A check that fails (other than by timing out) runs once more on the same
  commit, and only the second run's result counts. A check after a merge does not run again on a
  commit the last main check already passed on; **Check main now** always runs. While the last
  main check failed, automatic and
  [scheduled](#deliver-on-a-schedule) starts are on hold. The settings show the last result,
  its commit, when it finished and, for a failure, its exit code or that it timed out. While a
  check runs, after a merge or from **Check main now**, the settings and the Factory view show that
  it is running, on which commit and since when. **Check main now** starts a check and does not wait
  for it; it starts nothing while one already runs. Changing the main check command clears the last
  result.
- **Role models** pick the model for the **Author** and the **Reviewer** from that environment's
  providers. **Default** uses the project's model, and the reviewer defaults to the author's. With
  no author model and no project default model, a delivery does not start: Factory never picks a
  model or a provider for you. Each model has the
  options it describes, such as reasoning effort and service tier, and none where it
  describes none. An option is a request: the provider decides what it runs and how it bills.
- **Pipeline** lists **Start queued items**, then each step of an item's stage strip under the same
  name and in the same order: Author, Verify, Review, Pull request and Merge. Author, Verify and
  Pull request always run by themselves. Start queued items and Merge each choose between
  **You** and **Automatic**; on mobile, they show the same choice as a switch named
  **Start automatically** and **Merge automatically**.
  **Start queued items** set to **Automatic**, the default, has Factory start the project's Ready items labeled
  `autopilot` by itself (see [Deliver automatically](#deliver-automatically)); **You** pauses that
  queue. Under **Review**, **Code review** turns the built-in
  review off.
  **Add reviewer** adds up to five reviewers of your own, each with a name, instructions saying what
  it checks, such as security or test quality, and optionally its own model. Reviewers run one
  after another after verify, each on a new thread, under the built-in review rules plus their
  instructions. A blocking review from any of them goes back to the author as a review round, and
  every reviewer then reviews the fixed commit again, so more reviewers mean more review turns. A
  reviewer's name is shown in front of its review. A
  pipeline needs at least one review: the code review or a reviewer of yours. A parent's
  whole-branch review stays the built-in one. **Merge** set to **Automatic** has Factory merge each pull
  request as soon as it opens, which it does only after every review passed, at the commit those
  reviews judged, and marks the item done when the merge lands, whatever its Work source's
  **Close the item when its pull request merges** says. When the base branch moved since verify
  passed, Factory first brings in its latest changes with a merge commit and verifies again; this
  needs no new review, a verify failure starts a fix round, and a conflict sends the author a turn to resolve it.
  A project's deliveries merge one at a time, so each is verified on top of the one before. If the
  host refuses, for example over a required check, the delivery blocks: merge it yourself, or
  **Resume** to try again.
  A delivery keeps the setting it started with. A delivery you
  [reviewed and started](#review-and-start) runs every reviewer on the reviewer model you reviewed,
  not on a reviewer's own.
- **Limits** set how many **Fix rounds** and **Review rounds** a delivery may spend, and the
  **Verify timeout** in minutes. A delivery counts these as verification fixes and review
  follow-ups: repair turns that answer a failed verify or a blocking review. **Deliveries at
  once** caps how many of the project's deliveries can be in progress before an
  [automatic](#deliver-automatically) or [scheduled](#deliver-on-a-schedule) start begins another; leave it empty, the default, for
  no limit.
- **Blocking severities** choose which review findings require a fix, even when the review's
  verdict passes. **High** is selected by default; select any combination of High, Medium and
  Low, including none. A changes-required verdict, an unverified acceptance criterion or missing
  evidence still requires changes regardless of that selection.
- **High-risk effort** is the effort value used for high-risk tasks and second or later repair
  and review rounds, when the model offers it. It defaults to `xhigh`; enter a nonblank value
  of at most 64 characters that your model supports. Escalation never lowers a higher effort
  you chose. Mechanical fix-commit turns use `medium` when offered; that temporary choice does
  not become the effort for later turns.

Each command is one field holding an executable plus its arguments, not a shell line. You type
it on one line, such as `npm run test`: it is split on spaces, the first word is the executable,
and an argument that holds a space goes in quotes (`"my file.txt"` or `'my file.txt'`). Pipes,
`&&`, variables and wildcards are not interpreted, so put several steps in a script and run that.
Clearing the field removes the command.

The field suggests the scripts in the `package.json` of the project's checkout, run through the
package manager its lockfile names, and tested presets such as a frozen install. A checkout without
a `package.json` is offered a test preset only for a build file it holds: `Cargo.toml`, `go.mod`,
`pytest.ini` or `pyproject.toml`, or a `Makefile`. Any other command works too: type it in.
**Check** looks for the command where this environment would run it and says what is missing, such
as an executable not on its `PATH`, a runtime its script needs, or a Windows batch script, which has
to be replaced by the program itself. Neither runs anything or changes what is saved. A check that
finds the command does not say it passes; only a delivery runs it, in its own worktree.

If you pick another model for a role with saved options, it applies at once: options the new model
offers are kept, and a line under the picker names any it dropped. Pick the old model again before
you save to bring them back. A saved value the model does not
offer stays listed and flagged until you change it. A delivery you reviewed will not start or go on
with one.

These settings are defaults for future deliveries. A delivery you
[reviewed and started](#review-and-start) keeps what you reviewed. Any other delivery keeps the round
limits and pipeline it started with, and reads the rest as it goes: the verify and setup commands, the timeout and
the role models when each step runs, so a change applies to its next verify or thread, blocking
severities when a review is judged, and high-risk effort for each applicable turn. A role's thread
keeps the model and options it launched with.

Factory settings are stored on each environment for its own checkout of the project. Changing
them needs a live connection with the settings permission.

## Agents asking each other

A delivery's agents can ask one another a question while they work: a reviewer can ask the author
why something was done, and an author can ask the planner or a reviewer what a task, criterion or
finding means. Nothing needs setting up. The question appears as a turn on the asked agent's
thread, where that agent can read but change nothing, and its reply goes back to the one who asked.
An agent can ask three questions per turn and waits at most ten minutes for each; with no answer it
carries on. An agent that is busy, or has a turn waiting or queued, cannot be asked, and a question
to the author ends without an answer when other work arrives for the author, such as pull-request
feedback or a message from you. Agents cannot ask each other questions in a delivery the project
assistant handed over; a question an agent asks you still reaches you there.

## Customize prompts

To replace a prompt's rules, put a Markdown file in
`.foredeck/factory/prompts/` in the project's checkout on its environment. Factory reads this
canonical checkout, even while a delivery works on its separate worktree. A file changed only
in the delivery worktree has no effect until it reaches the project's checkout.

The seven names are `plan.md`, `author.md`, `review.md`, `fix-verify.md`, `fix-review.md`,
`fix-commit.md` and `integrate.md`. `review.md` also supplies the rules for later review rounds;
`integrate.md` controls the whole-branch review of a parent independently. Factory reads the
applicable file again for each new launch or turn, including retries and replanning. A delivery you
reviewed and started keeps the files you reviewed: a change blocks it before the next step that
reads that file, until you restore the file or review the delivery again.

Only the rules change. Item, branch, commit, receipt, findings and failure facts, the required
plan and review fields, and submission and reply instructions stay fixed. The server's
validation, verification and approval checks still apply.

A missing file uses the built-in rules. An existing override must be a readable, nonblank UTF-8
file of at most 64 KiB, with any symlinks staying inside the canonical checkout. An unusable file
blocks the delivery with the prompt's name; fix or remove that file and **Resume**.

## Start a delivery

On web and desktop, start one from an item in Work:

- **Start** on the item, then **Deliver**. The dialog opens on **Deliver** where the item can be
  delivered, unless it is an epic or has children, which open on **Break down**.
- **Deliver work item** in the command palette, for the item open in Work.
- **Deliver again** in the item's Factory section, once its last delivery was cancelled. A done
  delivery offers none; deliver it again from **Start** or the command palette.

While an item is open in Work, the command palette also offers **Resume delivery**, **Stop delivery
after this stage** and **Cancel delivery** whenever its Factory section offers the same control.
Cancel still asks you to confirm. **Open Factory** has no default shortcut; bind `factory.open` to
give it one.

Deliver is offered only on a live connection allowed to run agents, and only while the item has
no delivery that is not done or cancelled. A project with no verify command, or no model for its
author, is asked for it there (see [Before you start](#before-you-start)); the command palette
and **Deliver again** open that **Start** dialog for it. The project's repository needs at least
one commit and a Git remote for the pull request; without one, nothing starts. Each delivery
first fetches the branch your checkout tracks and, when your checkout is only behind it, starts
from that remote branch, so it includes pull requests already merged on the host. A checkout with
commits of its own, no upstream, or a failed fetch starts from its current commit. Your checkout
itself is never moved.

An item does not need acceptance criteria: a title or one line is enough. When it lists none, the
author and the reviewer each infer the few behaviors it asks for. The pull request description
lists the criteria the review judged, so check there that the item was understood as you meant.
Factory finishes an item best when it changes one of server, web or mobile and asks for at most five
behaviors; put a contract or shared client model the others need in its own item before them.

Agents start deliveries with the `factory_deliver` tool, one item at a time, or start
the project's next Ready item (see [Deliver on a schedule](#deliver-on-a-schedule)). The tool
refuses a project with no verify command or no author model and says which; you set them. Agents follow
them with `factory_status`, which reads one delivery or every delivery of an item. Called with
neither, it answers for the whole project: what runs, what holds the queue and what finished in the
last 24 hours. Instead of reading again and again, agents wait with `factory_wait`, which answers
when a delivery's status or stage changes, or when any delivery of the project starts, ends,
blocks or stops. To queue items, or take them out of the queue, agents call `factory_queue`, which
also releases an item held after a cancelled or failed delivery, as **Queue** in its Factory section does, and
answers each item's place in the queue or why it will not start. Agents stop, resume or cancel a
delivery with `factory_control`, but never one they work on. Only you decide a parent's plan. Agents in plan mode and outside clients you approved as read-only can only read.
A delivery's threads never run with broader permissions than those of the agent that started it.
Before writing or queuing items for Factory, agents read `factory_guide` once: how Work and Factory fit together, what makes an item Factory can finish, and this project's queue label and how it starts and merges.

## Deliver a parent

To split an item too large for one change, choose [**Break down**](./work.md#proposed-items) in its
**Start** and deliver the items you create from its proposal. A parent delivery started earlier still
finishes as described below, with the planner model and plan approval it was saved with.

A parent's planner reads the project on the delivery's new branch and worktree without changing it, and
submits a plan: tasks in order, each with a title, a summary, acceptance criteria and how each
criterion is tested. A planner that finds nothing to plan blocks the delivery, and shows its
note saying why when it gave one. **Resume** asks it to plan again, or cancel the delivery.

### Approve the plan

The plan waits for you in the parent item's Factory section, on web, desktop and mobile, as
**Waiting for you**. You can edit each task's title, summary, acceptance criteria and their tests,
change the order and remove tasks, then **Save plan**. You cannot add tasks or remove every task.
If the plan changes while you edit, choose **Keep my edits** or **Use the new plan**.

- **Approve plan** asks first. Save or discard your edits before approving. Factory refuses a
  plan with a task too long or with characters the source's files cannot hold; edit it and approve
  again. The plan cannot change after approval.
- **Reject plan** asks first, then ends the delivery. No child items are created. Its branch and
  worktree are handled as for a cancel; see [Stop, resume or cancel](#stop-resume-or-cancel).
  While Reject plan is offered, the Factory section does not also offer **Cancel delivery**.
- **Replan** sends the planner a note about what to change. Its new plan waits for you here in
  place of the old one.

### After approval

Factory creates one child item per task in the parent's source, under the parent and blocked by
the child before it. They are task files like the ones you write; commit them like any other
change. Each child is then delivered in plan order, one at a time, on the parent's branch and
worktree: a new author thread, verify, review and repair rounds, like a single item, and its own
Factory section on the child item. A child ends **Approved** without a pull request of its own.
A blocked child holds the parent until you resume or cancel it, and the parent's Factory section
says in one line how many children are approved and how many are blocked or waiting.

Once the last child is approved, the parent integrates: the server runs the verify command again
on the whole branch, and a reviewer on a new thread checks every change since the branch started
against every child's acceptance criteria. Then Factory opens one pull request for the branch
that lists each child item with its verified commit and review. A failed verify or a review that
requires changes blocks the parent with no repair round. Fix the branch if needed, then
**Resume** to verify and review it again with a new reviewer.

## Migrate a Looper goal

1. Create a Work item and put the Looper goal text in its description, including its requirements,
   constraints and acceptance criteria. Set the project's Factory verify command, and its setup
   command if the authors need one.
2. Open the item, choose **Start**, then **Break down**. Create the proposed items you want.
3. Deliver or queue each item. Factory opens a pull request for each; you decide when to merge.

This starts new Factory deliveries; it does not import Looper's runtime state or approvals.

## Deliver automatically

Factory can deliver your Ready items one after another by itself: queueing an item is all it
takes. Queueing adds the label `autopilot` to the item; the label is fixed, and items without it
wait for you. **Start queued items**, the first row of the **Pipeline** in the project's Factory settings, is
**Automatic** unless you change it. Set it to **You** to pause the queue: queued items keep their
label but nothing starts by itself until you set it back.

To queue an item, use **Queue** in its Factory section, on web, desktop and mobile:
it adds the `autopilot` label, and **Remove from queue** takes it off. Adding or removing the
label by hand does the same. The button shows on a `todo` item with no delivery in progress and
no result waiting on you, and only where the item's source lets Foredeck change labels.

On web and desktop, a new item can be queued or delivered from the **New item** dialog itself.
Where **Start queued items** is **Automatic** and the source takes labels, **Create and queue** creates it with
the `autopilot` label. Elsewhere, **Create and deliver** creates it and starts its first delivery,
as **Deliver** does; if Factory refuses, for example because the project has no verify command,
the new item opens with the reason shown.

On web and desktop, a `todo` item with no delivery always has a Factory section with **Deliver**,
which starts its first delivery. While **Start queued items** is set to **You**, the section offers no queue;
a queued item says it does not start, and **Open Factory settings** takes you to that setting. On
mobile, the section shows the same line and button for a queued item.

Factory then starts the next Ready item labeled `autopilot` as soon as one can start: when you
set **Start queued items** to **Automatic**, when a delivery is done, cancelled or blocked, when a main check finishes, when
something changes in Work, such as a new or edited item, and when the server starts. It picks
items the same way as a scheduled run and starts as many as **Deliveries at once** allows. Every
hold of [Deliver on a schedule](#deliver-on-a-schedule) applies: a failing main check, a main check
still running, deliveries blocked alike, the limit, nothing Ready, or a source Factory cannot read
completely starts nothing until one of those events comes again. When the project has a main
check, the next item starts after the check that follows a merge passes, not at the merge. Each delivery runs with the
project's roles and modes, as one you start from Work does.

When nothing starts, Factory says why after its last try: a queued item's Factory section shows
it after **Queued.**, and the Factory view puts it on each project's **Up next**
heading, which lists the queued items numbered in the order they will start, such as "Up next ·
starts when fd-a1b2c3 finishes". It names the delivery that holds the place, or says "starts after
you merge fd-a1b2c3" when that delivery's pull request waits for you. A blocked delivery holds no
place, so the queue never waits for it unless several are blocked the same way, which puts the
queue on hold. A queued item that other items block starts after they are done. Remove an item from
the queue with **×** on its row. The mobile app shows the same sentence above the deliveries.

With this setting on, you do not need a scheduled task to deliver a backlog. A scheduled task still
works, with or without it, for another label or a prompt of your own.

## Deliver on a schedule

Factory can take your Ready items one at a time without you starting each one. Create a scheduled
task in the project in **Settings → Scheduled tasks**, with a prompt such as:

> Deliver this project's next Ready Work item: call `factory_deliver` with `next: true` and this
> project's id. Report the delivery it started, or that nothing was Ready.

Each run starts at most one delivery, as a single item: an item Work shows as **Ready**, an
unblocked `todo` item nobody is working on and with no result waiting on you, that has no delivery
in progress. An item whose thread or delivery ended is skipped until you
[act on its result](./work.md#when-work-on-an-item-ends), so a finished or cancelled delivery is
never delivered again by itself. A cancelled item leaves the queue until you press **Queue**
or **Deliver now** in its Factory section; with the queue label still on it, **Queue** puts
it back in line without starting it. Factory also skips an item with an open linked thread, such as
one you started yourself; its queue line says it starts once that thread is settled. Factory looks at the Ready items of all the project's Work
sources and starts the one with the highest priority first, then the oldest: an item with no
priority comes after the low ones, and editing an item does not move it ahead. If Factory cannot
read a source's whole list, it starts nothing that run and says the list was incomplete. To
deliver only some items, label them and add the label to the prompt, as in "call
`factory_deliver` with `next: true`, this project's id and the label `autopilot`".

When nothing is Ready, nothing starts and the agent is told so; the next run looks again. To keep
parallel deliveries from colliding or a stuck backlog from growing, set **Deliveries at once** in
the project's Factory **Limits**. While that many of the project's deliveries are not done,
cancelled or blocked, ones with an open pull request included, a run starts nothing and the
agent is told how many are in progress. A blocked delivery waits for you without holding up the
rest; once you resume it, it counts again, even if that puts the project one over its limit. A
delivery you start yourself is never limited. If
Factory cannot read a Work source completely, or the source lists a task file Work cannot read,
it starts nothing listed after it and says the list was incomplete; check the source in Work.
Like any delivery, it needs the project's verify command, and its threads never run with broader
permissions than the task's agent.

When two or more of the project's deliveries are blocked for the same reason at the same stage,
Factory pauses the schedule: each run starts nothing and tells the agent the reason, the stage and
the blocked items, since every new item would likely block the same way. Fix the cause, then
resume or cancel one of those deliveries; the next run starts the next Ready item. Blocks for
different reasons do not pause it, and you can still start a delivery yourself from Work.

A main check that fails runs once more on the same commit, so one flaky failure does not hold
the schedule; only a second failure does. When the project has a **Main check** and the last one
failed, each run starts nothing and tells
the agent the commit it failed on and the log's path, so new work does not pile onto a broken
base branch. Fix the base branch, then use **Check main now** in the project's Factory settings;
on web and desktop the same button sits beside the hold notice in the Factory view, and a queued
item's Factory section links to those settings. Once a main check passes, the next run picks up
again, as it also does when the check after the next merge passes. A delivery you start yourself is not held.

## Review and start

On desktop, web and mobile, the project assistant's **Ideas** list offers **Review** on each idea. It shows
what starting would capture and run: the short title, goal, acceptance criteria, restrictions and
decisions, what changed since the last capture, where it goes, each role's model and options, the
pipeline (which reviews run, in what order, and whether a plan waits for your approval), the
limits and the project's prompt overrides. Conversation notes are listed apart, since neither the Work
item nor the agents receive them. You can edit the title, goal, criteria and restrictions there;
saving starts nothing, and an edit made after someone else changed the idea is refused rather than
overwriting theirs.

**Start delivery** captures the idea in Work and queues exactly one delivery, in one step, so there
is no go-ahead to save first. Anything that stops a start is listed at the top of the review. Edits
are saved or discarded before you start or close it. It needs a connection allowed to write Work items and to run agents. If
anything you reviewed changes while it runs, nothing is authorized or started and you review it
again; whatever was already captured stays in Work.

Until you start, everything here is the project's current settings. Once you do, the delivery keeps
what you reviewed for good, across stops, resumes and restarts: the role models and options, the
verify and setup commands, the limits, blocking severities, high-risk effort, pipeline, repository,
runtime mode and prompt overrides. It keeps them as limits, not permissions: withdrawing your go-ahead,
narrowing the project's default mode or a provider dropping a model still stops the next step, with
nothing substituted. The fix, review and fix-commit rounds count for the whole delivery, so a resume
never adds any. The timeout applies to each command; there is no limit on total time.

To go past what a reviewed delivery was allowed, or past a blocked setting you have since changed on
purpose, review the idea again while the delivery is **Stopped** or **Blocked**: **Review and resume**
hands it the new values and it keeps counting what it used. It stays a single item or a parent, as it
started. If the idea itself changed, cancel the delivery first. After a reviewed delivery failed or was cancelled, only a new review starts another
attempt: **Retry** is not offered, and the assistant cannot queue the idea again. Agents cannot authorize one.

## Hand work over from the project assistant

On desktop and web, the [project assistant](./composer.md#project-assistant) can also deliver an idea
you agreed on through Factory, without a review of its settings. Discussing it starts nothing; each
step waits for you to ask:

1. **Capture.** Ask the assistant to record the idea in Work. With `assistant_capture_work` it
   writes the goal, acceptance criteria, constraints, decisions and open questions into one item.
   If the project has several Work sources, say which to use. An idea Factory should plan into
   tasks needs a Markdown source.
2. **Review.** Read the item in Work. If you edit it or the idea changes, ask for a new capture:
   a capture that changes the item withdraws your go-ahead, which the assistant cannot save again
   until your next message, and an item edited since its capture
   is not queued until you have decided which version stands. If you keep your own edit, the
   assistant records the item as you left it and writes nothing, so there is nothing new to
   review: say "keep my edit, go ahead" in one message and it queues the delivery right away.
3. **Authorize.** Tell the assistant to go ahead. It saves your go-ahead with
   `assistant_revise_brief` and queues the delivery with `assistant_assign`. The project needs a
   verify command; open the project's settings and use **Factory**.

The assistant's **Assignments** list shows where each delivery is and why, with links to its Work
item, thread and pull request. The assistant can also stop, resume, retry or cancel it with
`assistant_control`, and answer with `assistant_answer` a live question that Factory's own running
agent asks you. On mobile, open **Assistant** from the **Foredeck** menu in the threads header
(iOS) or toolbar (Android) for the same ideas, assignments, controls and review.

### Slot waits

The assistant runs two assignments at a time on an environment, in priority order, and an
assignment that keeps being passed over goes first. A delivery holds its slot until it next rests:
waiting at the plan gate, stopped, blocked, or with its pull request open and nothing left to do.
When it has more to do and no slot is free, its status says **Waiting for a slot** and it shows
**Waiting for a project assistant slot**. That asks nothing of you, and it starts by itself once a
slot frees up.

Stopping a delivery before Factory has started it frees its slot and keeps the delivery. **Resume**
waits for a slot and starts that same delivery; **Cancel** asks first, then ends it. **Retry** is for an assignment
that failed or was cancelled without a review, and starts a new delivery.

### Follow-ups that wait

Pull request feedback, a usage-limit resume, a delegated agent's question or result, and background
work that finishes are follow-ups T3 starts on a delivery's threads by itself. A delivery's
follow-up also needs a slot, so it can wait, and the assignment says which ones do:

- **Unknown origin.** When T3 cannot tell whether a follow-up came from the delivery or from your
  own turn on the thread, the notice says so and it counts as the delivery's. Your own messages
  and their follow-ups never wait.
- **Blocked.** A follow-up waits without taking a turn while the Work item changed, is closed or
  cannot be read, or your go-ahead was withdrawn. It goes on once that is restored; cancelling the
  assignment drops it.
- **Lost background work.** Background work that finished while waiting does not survive a server
  restart. The notice names the thread; open it and ask the agent to check that work.

### When the delivery has ended

Automatic work that arrives after a delivery ended is not done. Nothing acts on it, and the
assignment's notice says what you can do: review the pull request yourself, answer a question in
its thread, read a delegated result there, or retry the assignment for a new delivery. Messages you
send on those threads still run.

### What stays with you

Agents on a delivery the assistant manages cannot message, start, schedule, hand off or watch other
work, or answer a question when the answer would start a new turn. They delegate a subtask with
`delegate_task`, which runs under the delivery's slot, or ask you to do it. Once the delivery has
ended they cannot delegate either.

Approving a parent's plan and merging the pull request stay yours: approve, edit or replan in the
item's Factory section, and merge from that section or on your pull request's host. The assignment completes only after
the merge and Factory's close-out, not when the agents finish, the review passes or the pull request
opens. A pull request closed without merging cancels it.

## Follow a delivery

The item's Factory section shows the delivery's status, its buttons and a strip of its stages with
the current one marked. The strip's steps are Plan, Plan approval, Author, Verify, Review, Pull
request and Merge, and every other place that names where a delivery is, such as its Work row, its
Factory page row and the mobile list, uses the same step: a repair counts as the Verify or Review it
answers, recording and integrating as Review, and following the pull request through as Merge. The
section says nothing those already say: a delivery that is queued, running or
opening its pull request shows no sentence under them. Once its pull request is open and nothing
else is running, it offers **Open pull request** and **Review changes**, with the reviewer's notes
and one line such as `PR #9 · 3 files, +40 −2 · verify passed · review: no findings`: verify says
how many fixes it needed when it needed any, and the review gives its findings by severity. Where
the project merges pull requests automatically, the strip's last step reads **Merge · automatic**
and the one line says it merges by itself once the host allows it. When the host allows the merge (no checks failing or still running, no conflicts, not a draft, and you may
merge), **Merge** comes first; it asks you to confirm and names the merge method. The item's Work row
and its Factory view row offer the same **Merge** with the same confirmation; what happens to the
item then is under [When the pull request merges or closes](#when-the-pull-request-merges-or-closes).
An open pull request is not done: only a merge you make finishes it. A message in a thread from earlier in the delivery stays as it was
written, so where it says Factory is still running, this section and the assistant's
**Assignments** list say what is true now.

**Pending actions** lists what the delivery waits on someone for, here and in the assistant's
**Assignments**: each says what kind of decision it is, why it is asked, who asks and where it is
decided, and listing it decides nothing. A question an agent asks never grants a permission, and a
permission is only ever decided in its thread. A delivery whose mode the provider's host refuses,
or whose thread's automatic turn that host refused, runs nothing and shows that here, with the modes
that host allows; see
[permission modes](./permission-modes.md#when-a-hosts-policy-refuses-a-mode). A parent also shows
this for the child it waits on, with a link to that child's item, where you resume it.

**Details** holds the delivery's record and starts folded. It begins with what stopping, resuming
and cancelling the delivery come to where they still apply. Once you open or close it yourself it
stays as you set it until the item is delivered again. The item's
**Work status** and **Human assignee** from its source and the **Factory delivery** status are
separate, and shown separately: on web the item panel shows the Work status and assignee in its
header and the delivery's status in the Factory section's header, and Details adds the project
assistant's **Queue priority** when the assistant has set one, which is not the item's own
priority, and the delivery's branch. Factory never rewrites the item's fields to match its delivery.
The Factory page and the assistant's lists show all of them the same way, and say
**Not available** when a source could not be read in time. A change made in Work or to a queue
priority shows at once; one made directly in a tracker shows when you return to the Factory page, or
within a few minutes.

Details counts **verification fixes** and **review follow-ups**, the repair turns a failed verify
or a blocking review took, and **fix-commit turns**, with what each has left, beside how many verify
and review attempts ran; it lists only the counts the delivery used, and none when it used none. One
repair after a blocking review shows one review follow-up and two review attempts. A delivery you
[reviewed and started](#review-and-start) counts what you approved for the whole delivery; any other
delivery counts since its last resume, which Details says once it was resumed. The timeline lists each
step in order (author, verify, review, repair, record, pull request) with its outcome, how long it
took (or when it started, while it runs) and its attempt from the second on, the verify receipt or
review it produced, and the findings a review raised. A step that ran an agent also says the tokens
its own turns used, such as "6.0M in · 98% cached · 23k out", where cached is the share of input read
from the provider's prompt cache; a repair counts only its own turns, and a provider that reports no
usage shows none. Details totals the tokens of all the delivery's steps and the highest context any
of them reached. A record step that passed is
left out, since it asks nothing of you; one that did not pass stays listed. **Open thread** opens the
thread a step ran on. On mobile, the item's screen in Work shows the same next action, Details and
controls, **Deliver** is in the item's **Start** sheet, and **Deliver again** is in its Factory
section once a delivery was cancelled.

Details also says what each role runs on. **Reviewed** is the value your review holds it to, and
**Requested** is what its latest turn actually asked for, or what its launch would ask for before it
has one. They can differ: a high-risk task or a later round can raise the effort to the high-risk
effort you reviewed, and a fix-commit turn asks for `medium` for that turn alone. **Read now** marks a
delivery without a review, whose next step reads its values then. Beside each is what the provider
reported for that role's thread, or **Not reported** where it reported nothing, which says nothing
about whether your request was honored.

Factory's threads are linked to the item but do not offer **Mark done** or **Move back to To do**
while the delivery runs. The item's status changes on its own only three times: to in progress
when the delivery starts, for a To do item of a Markdown source with **Mark as in progress on
start** on; back to To do when that delivery is cancelled while the item is still in progress; and
to done once its pull request merges, as described under
[When the pull request merges or closes](#when-the-pull-request-merges-or-closes). Once a
delivery is done, the item itself says so and offers **Mark done**, where its source takes it, and
**Dismiss**; the Factory section offers no **Deliver again**. A cancelled delivery's item says it is
out of the queue in its Factory section instead, with **Queue** and **Deliver now** when
automatic start is on and the item carries the queue label, and **Deliver again** otherwise.
**Queue** there offers an Undo.

## When the pull request gets feedback

Factory watches the pull request on the thread it is linked to: the author's thread, or for a
parent the last child's author's. When a check fails, someone comments or the branch starts to
conflict, T3 Code wakes that thread, and Factory follows the agent's answer as a round of the
delivery: once the turn ends, the server verifies the branch again, a reviewer on a fresh thread
reviews it, and Factory records the approval and pushes the approved commit to the same pull
request. It does this even when the agent changed nothing, so the pull request only ever holds
verified, reviewed commits. Feedback that arrives during a round is followed too, once the agent
is done with the round or the pull request is open again. Checks that all pass start no round,
nor does a repository that reports no checks at all.
Comments from the account the pull request was opened under start no round, since agents comment
under that account too.
A single item's rounds count against the fix and review rounds the delivery has left, and a round
that fails or runs out of rounds blocks like any other; **Resume** verifies and reviews again
before pushing. Turns you send on the thread yourself are yours and start no round, and
cancelling the delivery leaves them running.

With [SonarQube connected](./project-settings.md#sonarqube), a failed quality gate is one of those
failing checks, and the wake names its failed conditions and first new issues. The round's
reviewer is shown the issues SonarQube still flags and does not approve over them; it may propose
one as a false positive, which you apply or ignore. A delivery's first review runs before the
pull request exists, so it sees none of this.

For a parent, each round is judged like its integration: the server verifies the whole branch, a
reviewer on a new thread checks every change since the branch started against every child's
acceptance criteria, and Factory pushes the approved commit to the parent's one pull request. The
children stay approved. A failed verify or a review that requires changes blocks the parent with
no repair round. Fix the branch if needed, then **Resume** to check the branch, verify it and
review it again with a new reviewer before pushing. If you delete the thread the pull request is
linked to, the parent blocks, and resuming it blocks again.

If T3 Code stops watching the pull request, because it cannot read it from the host or after too
many comment-only updates, or cannot start watching it, as on a thread you archived, the delivery
blocks: Factory no longer hears of its feedback. **Resume** watches it again, reopening the
delivery's thread if you settled it; bring an archived thread back from **Settings → Archive**
first. Cancelling the delivery stops the watch Factory started and the
turns it woke the thread for, but not a watch or a turn you started yourself.

## When the pull request merges or closes

Factory follows the pull request on the thread it is linked to: the author's thread, or for a
parent the last child's author's. A merge you make with **Merge** in T3 Code, or one Factory makes
because **Merge** was set to **Automatic**, marks the item done when it lands, whatever its source's
settings. A merge made on the pull request's host follows the Work source's **Close the item when
its pull request merges** setting, which is off by default: on, Factory marks the item done; off,
it leaves the item's status alone. Where the item is not marked done, because of that setting or
because marking it failed, it waits on you as **Merged** with **Mark done** and **Dismiss**, and is
held from scheduled delivery until you act; where marking it failed, the item says why. A source
that cannot mark items done closes them itself. A parent's
child items are treated the same way, each by its own source's setting, and items already done or
cancelled are left as they are; with the setting off you mark each child item done yourself, and
until then each still blocks the next. Then Factory removes the delivery's worktree,
unless it has uncommitted changes, a thread is still working in it, or a commit is missing from the
branch on the remote. The branch always stays. The
delivery then shows **Done**, and Factory settles the delivery's idle threads, except one you wrote
in after Factory's last turn there, one where you watch a pull request, and one waiting to resume
after a usage limit; **Unsettle** reopens any of them. A week after a delivery is done or cancelled, Factory archives those of its threads that are still settled and that you have not written in since; they stay one click away from the item's stage history, and **Settings → Archive** brings any back. If an item that should be marked done cannot be, the delivery blocks; **Resume** tries again. A
worktree that cannot be removed stays, and the delivery is done anyway.

Factory never marks a [SonarQube backlog](./work.md#sonarqube) item done itself. After the merge
it waits up to half an hour for an analysis of the main branch to stop reporting the item's
issues, then finishes. If none has by then, the delivery blocks; **Resume** once SonarQube has
analysed the merge.

Closing the pull request without merging cancels the delivery and posts a comment on the item.
It never closes the item, whatever its source's setting: like any cancelled delivery, the item
is out of the queue until you queue or deliver it again, and a cancelled parent's child items wait
the same way. The branch and commits stay, and the worktree is removed as for a cancel (see [Stop, resume or cancel](#stop-resume-or-cancel)); a parent's approved children keep their approval. A merge
or close during a feedback round ends the round the same way.

Factory notices a merge or close made outside the app on that thread. If you settle the thread,
Factory checks the pull request on its host instead, within about five minutes.

## Stop, resume or cancel

- **Stop after this stage** lets the current stage finish. The delivery shows **Stopping** and becomes
  **Stopped** at the next stage boundary, before it would verify, start a review or repair round,
  record or open the pull request. A parent also stops before the plan waits for you, before its
  next child and before it integrates. A problem found before then still blocks it.
- **Resume** on a delivery that is still **Stopping** takes back the stop: it goes on running from
  the step under way, with the rounds it has already used.
- **Resume** on a **Stopped** or **Blocked** single item or child checks its branch again and
  verifies it before going on, even if nothing changed, unless all that is left is opening the
  pull request for the commit it approved. It also gets a fresh set of repair rounds within the
  limits it started with, unless you reviewed it, which keeps counting. If you deleted its author's
  thread, or its reviewer's thread while the reviewer still has to check the author's reply, it
  blocks again; cancel it and deliver the item anew. A single item or child blocked because its
  branch did not settle goes on by itself when a later turn in its author's thread ends with the
  work committed. It then verifies and reviews with the rounds it has already used.
- **Resume** on a **Stopped** or **Blocked** parent goes on from where it is. Before you approve
  its plan, a parent stopped where the plan waits for you waits for you again on the same plan,
  without verifying, even if you deleted the planner's thread; otherwise its planner gets a new
  turn to plan again, and if you deleted the planner's thread it blocks again; cancel it and
  deliver the item anew. Once its plan is
  approved, deleted planner or reviewer threads do not hold it back. It creates the child items
  still missing, keeping those already created, or goes on with the first child not yet approved,
  and never creates a child twice. After its last child is approved, it integrates again with a
  fresh verify and a new reviewer on a separate thread, with no repair round.
- **Cancel delivery** asks first, then interrupts what the delivery's agents are working on and
  ends it, and the item leaves the queue. Once their runs have stopped, the delivery's threads are
  settled as a finished delivery's are; one you wrote in after Factory's last message, or one
  watching a pull request, stays open. Cancelling a parent also ends its child deliveries. Cancelling a child ends its parent
  and the parent's other children. Approved children keep their recorded approval, and their
  items can be delivered again. The branch and commits stay. Factory pushes a branch with commits its remote lacks to the remote under the same name, after the same checks as a pull request and without opening one; a push those checks refuse is skipped, and the cancel stands. Once the delivery's threads have stopped, Factory removes its worktree when every commit is on the branch on the remote, nothing is uncommitted and no thread is working in it, and otherwise keeps it. A delivery that committed nothing has its worktree removed without a push, when nothing is uncommitted and no thread is working in it. Verification or a pull request the server has
  already started finishes, but no longer changes the delivery. A pull request stays open on its
  host. Delivering the item again starts a new delivery on a branch of its own, named like the
  first with `-2`, `-3` and so on added.

A delivery that is done or cancelled does not reopen: deliver the item again instead, from
**Start** after a done one. A done one shows its status and one line such as `PR #9 merged 8m ago · 3 files, +40 −2`;
a cancelled one shows when and in which step it was cancelled beside its status. Its record stays
folded under **Details**. Where a control is not offered, Details says why, such as a lost connection or a session without the permission.

## When a delivery needs you

A delivery needs you when its next move is yours: it is **Blocked**, **Waiting for you** or
**Stopped**, or its pull request is open and waits for your review. For a blocked or waiting
delivery, the item's Factory section shows the reason, such as verify still failing with no fix
round left, a review still requiring changes with no review round left, the same failure after a
repair, or code that changed during review. After the reason it says what to do next, for most reasons what
**Resume** does, so you can tell whether to resume, to change something first, or to **Cancel
delivery** and deliver the item again. A deleted thread, for example, cannot be brought back:
resuming goes on without it where it can, and blocks again where the delivery still needs it.

When verify blocked the delivery, on web and desktop the section also shows the end of that verify's
output under the reason, so you can see why it failed without opening a thread, and an **Open verify
settings** button that opens the project's Factory settings at the verify command, so you can fix
it. **Resume** runs the verify command saved at that moment, not the one the delivery started with.
While that command is the one that failed, **Open verify settings** is the main button and the
section says when Resume would run the same command on the same commit, as after a repair that
changed no code. Once you save a different command, the Save row says how many deliveries are
blocked on verify, and the section says when the command changed and which one **Resume** runs,
with Resume as the main button again. On mobile the section makes the same choice; what Resume
does in full is under **Details**.

The sidebar's **Factory** button on web and desktop counts every delivery whose next move is yours,
including a stopped one and a pull request waiting for your merge.

To see what needs you everywhere at once, open **Factory** from the sidebar or the command palette
on web and desktop, or on mobile tap **Factory** in the threads header (iOS) or toolbar (Android).
It lists the active deliveries of every connected server that offers Factory, across projects, with
those that need you first. Each row shows the item's key, title and status, then its project, its
stage, how long the delivery has run and the reason a blocked or waiting one waits; a pull request
waiting for you shows the same one line as its item, without its size. A blocked
delivery's next step shows on its item; on mobile it also shows under its reason in the list. A
blocked delivery the project assistant follows shows the same step. A server that
offers Factory but is not connected is named instead, and its deliveries return once it reconnects. Opening one takes you to
its item in Work, where you resume or cancel it. On web and desktop, a blocked or stopped delivery
can also be resumed from its row, a delivery waiting for its plan's approval offers **Review plan**,
which opens its item, and a pull request ready for your review can be merged from its row after the
same confirmation. On web and desktop, a project whose failed main check
holds its automatic and scheduled starts is named there too, even with no active deliveries.

On web and desktop, the Factory view also keeps what finished in the last 24 hours, so it still
answers what happened overnight after midnight. Under the active deliveries, **Finished in the last
24 hours** counts how many merged and how many were cancelled. Every delivery that did not merge is
listed right there, with the stage it was cancelled in and how long it ran; the merged ones are
folded below, newest first. Each row opens its item in Work. When many finished, the newest are
listed and the counts still cover them all. With nothing finished in that time, the group is not
shown.

Factory also posts one comment on the Work item each time a delivery becomes blocked or starts
waiting, so the GitHub issue, Jira issue, Sentry issue or task file shows it too; for a SonarQube
item the comment goes on one of its open issues. It posts again when a commit is approved, when the
pull request opens or a feedback round updates it, when it is merged, when it is closed without
merging, and when you cancel the delivery, so the item's last Factory comment says how it ended. Each comment ends with a reference Factory uses to avoid posting it twice, which Foredeck
leaves out when it shows the comment. Factory sends no notifications.

## What Factory will publish

A new delivery works on a branch named `feature/<item key>-<title>`, with any AI tool's name left out.
Its pull request gets a short Conventional title such as `feat(export): fd-7k3qa2 Add the export
button`: the type and scope come from its commits, the summary from the item's title, shortened
between words and never inside one. Its Work item stays as you wrote it.

Before every push and pull request, feedback rounds included, Factory checks the branch's prefix
(`feature/`, `bugfix/`, `chore/` or `docs/`), the name the push would give it on the remote, each
commit's message and identities, and the title and body. Git can push a branch under a shorter name:
with a remote called `feature`, or an upstream that renames it, `feature/x` lands as `x`. Factory
checks the name it lands on, and pushes only there, to the push URLs it checked, which takes Git 2.46
or later on the environment that runs the project: with an older Git it pushes nothing and the
delivery blocks. The check covers every
commit of the delivery, pushed or not, and any earlier commit the push would be the first to put on
the remote; history the remote already holds is left alone. It refuses
malformed subjects, AI tool names and generated attribution, including a trailer a commit hook added.
Human co-authors, sign-offs and task references are fine. If something fails, nothing is pushed and
the delivery blocks, saying what failed and what to do. Factory never rewrites a commit or renames a
branch:

- **A commit** that fails: correct it on the branch, or cancel and deliver the item again, then
  **Resume**.
- **A commit from before the delivery** that fails, which the branch it started from holds and the
  remote does not: correct it on that branch, or put the project's checkout on a commit the remote
  already holds, then cancel and deliver the item again.
- **The remote** that cannot be read: Factory cannot tell what a push would add. Check the branch's
  remote and your access to it, then **Resume**.
- **The name on the remote** that fails: rename the remote whose name starts the branch's, or remove
  the upstream that renames it, so a push keeps the branch's name, then **Resume**.
- **Where the push goes** changed after the check, such as the remote's push URL or a URL rewrite in
  your Git settings: Factory pushes nowhere it did not check, whatever your settings say by then, and
  stops before the pull request. Keep or restore where the branch should publish, then **Resume**,
  which checks that destination again before pushing.
- **Git** on the environment that runs the project cannot hold the push to the URLs Factory checked:
  update it there to 2.46 or later, then **Resume**.
- **The title or body** that fails: change the item or the verify command, then **Resume**. A title
  whose first word is too long to fit, such as a long address, needs a shorter opening.
- **A delivery from before this check**, on a `work/...` branch: it can no longer publish. Its branch,
  pull request and commits stay as they are; cancel it and deliver the item again.

Once a pull request is open, Factory reads what the host saved. If the title, body or branch is not
what it should be, or the host cannot be read, the delivery blocks with the pull request recorded.
Factory edits nothing there: correct it on the host, then **Resume**, which checks it again before
pushing anything else.

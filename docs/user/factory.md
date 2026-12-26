# Factory

Factory delivers a [Work](./work.md) item for you. A delivery runs an author agent on a new branch
and worktree, verifies its commits by running the project's verify command on the server, and has
a reviewer agent on a fresh thread check the verified commit. Failed checks and blocking findings
go back to the author as repair rounds; the same failure on the same tree twice ends the repairs
early. Once a commit passes verify and review, Factory opens one pull request for the branch, or
one in each repository it changed in a [project of several](#projects-with-several-repositories).
Merging it is up to you, unless the project's pipeline merges automatically.

A delivery keeps one row in the thread list, its author's thread, with its reviewer threads
grouped under it.

## Before you start

A delivery needs three things:

- **A verify command.** It runs in the delivery's worktree after each change and decides whether
  the work passes, so use the command that runs your checks. With none saved, Factory runs the
  project's own `verify`, `check` or `test` script, in that order. It must leave the checkout as it
  found it: a run that commits or changes files blocks the delivery.
- **A model for the author.** The author uses the project's default model unless you pick one.
  With neither, nothing starts: Factory never picks a model or provider for you.
- **A repository with at least one commit and a Git remote** for the pull request. In a
  [project of several repositories](#projects-with-several-repositories), each of them needs both.

You do not have to open settings first. **Start** on an item asks for a missing verify command or
author model, and **Save and deliver** saves them and starts. Everything else lives in the
project's settings under **Factory**, and the defaults work:

- **Setup command** runs once in a new delivery worktree before the author's first turn, for
  example to install dependencies. Left empty, a project with exactly one package manager's
  lockfile installs from it (such as `npm ci` or `pnpm install --frozen-lockfile`).
- **Main check** runs after a pull request merges, on the base branch's latest commit in a fresh
  worktree. Left empty, it runs the verify command; save a lighter command if that is too slow.
  A command that tests only a branch's changes tests nothing on main, where the branch is the
  base itself, unless it reads `FACTORY_MAIN_CHECK_LAST_PASSED`: the last commit whose main check
  passed, kept through later failures, or empty when none did (or when it passed on this very
  commit). Compare with it to test everything merged since. A project of several repositories
  gets no such variable.
  A failure other than a timeout runs once more on the same commit, and only the second result
  counts. While the last main check failed, Factory starts nothing new by itself, so work
  does not pile onto a broken base branch. Instead it writes one high-priority item to fix main
  in the project's first source that can create items, naming the command and the commit and
  quoting the end of its log, queued when items start by themselves. That item is the only one
  that may start while main fails. When a later main check passes, the hold ends, and the fix
  item is closed with a note if nothing started it. You can also fix the branch yourself, then
  **Check main now**.
- **Models** pick the author's and the reviewer's model and options, such as reasoning effort.
  The reviewer defaults to the author's model. An option is a request: the provider decides what
  it runs and how it bills.
- **Pipeline** sets whether queued items start by themselves and whether pull requests merge by
  themselves, and which reviews run. You can add up to five reviewers of your own, each with
  instructions saying what it checks and optionally its own model. They run one after another,
  and a blocking review from any of them sends the author a repair round, after which every
  reviewer checks the fixed commit again. A pipeline needs at least one review.
- **Limits** cap the fix and review rounds a delivery may spend, the verify timeout, and how many of
  the project's deliveries may run at once before Factory starts another by itself.
- **Blocking severities** choose which review findings must be fixed. High is the default. A
  review that requires changes, an unverified acceptance criterion or missing evidence always
  needs a fix.
- **High-risk effort** is the effort used for high-risk tasks and for the second and later repair
  and review rounds, when the model offers it. It never lowers an effort you chose.

A command is one executable plus its arguments, not a shell line: pipes, `&&`, variables and
wildcards are not interpreted, so put several steps in a script and run that. **Check** says
whether the environment can find the command; it does not run it.

These settings are defaults for future deliveries. A running delivery keeps the round limits and
pipeline it started with, and reads the rest when each step runs, so a changed verify command
applies to its next verify. A delivery you [reviewed and started](#start-from-the-project-assistant)
keeps everything you reviewed. Settings are stored per environment, for that environment's
checkout of the project.

## Start a delivery

Choose **Start** on an item in Work, then **Deliver**, or **Deliver work item** in the command
palette. Deliver is offered on a connection allowed to run agents, while the item has no delivery
in progress.

Each delivery starts from your repository's default branch, freshly fetched, whatever branch your
project folder has checked out, and its pull request targets that branch. The default branch is
the one your host names, or else the one your remote's `HEAD` points at. If it cannot be found or
fetched, the delivery does not start and says why. A Work item's **Implement** and **Plan**
threads that work in their own worktree start from the same place. Your checkout is never moved.

To start from your checkout instead, set **Top-level items start from** to **Checkout** under
**Branches** in **Settings → Factory**. Then a delivery fetches the branch your checkout tracks and,
when your checkout is only behind it, starts from that remote branch; a checkout with commits of
its own, no upstream or a failed fetch starts from its current commit. A delivery or thread
already started keeps the base it started from.

An item with a parent, such as a Jira ticket under an epic or a GitHub sub-issue, works on its
parent's branch instead, so an epic's tickets collect there rather than landing on the default
branch one at a time. The branch is named by **Parent branch pattern** under **Branches** in
**Settings → Factory**, `release/{key}` unless you change it: `{key}` is the parent's key and
`{slug}` its title, as in the item's own `feature/` branch. When the parent's branch does not exist
yet, Factory makes it from where an item with no parent starts and pushes it to your remote; when
it does, Factory fetches it first. The item's pull request targets the parent's branch, and before
it merges Factory brings in what merged into the parent's branch since. A sub-task under a story
under an epic works on the story's branch, which is made from the epic's. When the parent cannot
be read or its branch cannot be made or pushed, the delivery does not start and names the parent
and the branch; it never falls back to the default branch. Factory's answer to a start names the
branch the delivery started from.

When Factory merges a child's pull request and sets the child done, it checks the parent. If every
child of the parent is done and the parent's branch has commits its base lacks, Factory opens a
pull request from the parent's branch into the branch it was made from. It is titled with the
parent's key and title, and lists the children merged into it with their pull requests. Turn on
**Parent pull request as draft** under **Branches** to open it as a draft. Factory writes a note on
the parent linking the pull request. It never opens a second one while one is open, and it never
sets the parent done: review and merge the pull request yourself. If the pull request cannot be
opened, the reason is written as a note on the parent, and the child's delivery still finishes.

Factory checks only when it closes out a merged child. If you close the last child by hand in your
tracker, no pull request opens for the parent; open it yourself. The same applies one level up: a
story's pull request into its epic's branch leads to the epic's pull request only when Factory
closes the story out after a merge. If you merge the story's pull request by hand, open the epic's
yourself when its children are done.

An item does not need acceptance criteria: a title or one line is enough. When it lists none, the
author and the reviewer each infer the few behaviors it asks for, and the pull request
description lists the criteria the review judged, so check there that the item was understood as
you meant. Factory finishes an item best when it changes one of server, web or mobile and asks
for at most five behaviors; put a contract or shared model the others need in its own item first.

Factory delivers one item per delivery. To split an item too large for one change, choose
[**Break down**](./work.md#proposed-items) in its **Start** and deliver or queue the items you
create. A parent delivery started before Factory stopped starting them still finishes: approve or
replan its plan in its Factory section, and its children are delivered in order on one branch
with one pull request.

Agents start deliveries with the `factory_deliver` tool, follow them with `factory_status` and
`factory_wait`, queue items with `factory_queue`, and stop, resume or cancel with
`factory_control`, never a delivery they work on. They read `factory_guide` before writing items
for Factory. A delivery's threads never run with broader permissions than the agent that started
it, and agents in plan mode or read-only clients can only read.

## Projects with several repositories

In a [project with several repositories](./multi-repo-projects.md), a plain folder of repositories
or a repository that tracks others, one delivery covers all of them with one branch name. Its
threads work in one workspace laid out like a worktree thread's: each repository the project
tracks gets a worktree on that branch, started as a single repository's would be. A project that
tracks more than 8 refuses to start until you leave some out with `ignoreRepositories` in its
`t3.json`.

- **Verify runs once per change, in the workspace's project folder**, not once per repository.
  Your verify command has to cover every repository from there, for example a script that runs
  each repository's checks in turn. A run that commits or changes files in any repository blocks
  the delivery.
- **One review** judges the whole workspace, including whether the changes fit each other.
- **One pull request in each repository the delivery changed**, and none in the others. Each pull
  request lists the others.
- **Merging goes in order.** Whether the pipeline merges automatically or you choose **Merge**,
  Factory merges the pull requests one at a time, in the **Merge order** set under the project's
  pipeline; repositories it does not name follow by name. Before merging any, Factory checks that every one
  can merge at its reviewed commit, and merges none if one cannot.
- **When one merge fails**, for example over a required check, the merges stop there. Those before
  it stay merged, since a merge cannot be taken back, and the rest stay open. The delivery blocks
  naming what merged, what failed and why, and what was not tried. Fix the cause and **Resume**: the
  next merge takes only those not merged yet.
- **The main check runs once, after the last pull request merges**, in a fresh workspace of every
  repository at the latest commit of the branch its checkout tracks, run from the project folder
  like verify. It is skipped when no repository moved since a check that passed. A failure's fix item lists the
  commit of each repository.
- **A start reviewed in the project assistant** lists each repository with where a push and a pull
  request from it would go. The delivery publishes only to those: if a repository was added since
  the review, or one now pushes or opens its pull request elsewhere, it stops before its next step
  and names that repository. Restore it or review again. A review never lists a submodule, so a
  reviewed delivery that changed one publishes nothing and names the submodule; deliver such a
  change from Factory without a review.
- **An item under a parent** starts each repository from the parent's branch where it exists, and
  from the repository's own base where it does not yet. The parent's branch is made and pushed in a
  repository only when the item's pull request there is opened, so a repository no child changes
  never gets one; each of the item's pull requests targets the parent's branch of its repository.
  When that branch cannot be made or pushed, the delivery blocks naming the repository. Once every
  child is done, Factory opens one pull request from the parent's branch in each repository where
  it has commits its base lacks, each naming the others, and one note on the parent links them all.
- **A submodule is a repository of the delivery too.** In a project of several repositories, a
  submodule checked out in one of them is verified and reviewed with the rest. To change it, the
  author commits inside it on the delivery's branch, then commits its new pin in the repository
  that holds it. Factory pushes the submodule to its own remote and opens its own pull request
  first, then the one that pins it, and each lists the others. A submodule the delivery did not
  change, or only moved to a commit its remote already holds, gets nothing. A changed submodule
  with no remote Factory can push to blocks before anything is published, naming it.
- **A submodule's pull request merges first.** When its host gives the merged work a new commit,
  as a squash merge does, Factory pins that commit in the repository that holds the submodule,
  verifies the workspace again, then merges that repository. A clone of the merged repositories
  with `--recurse-submodules` then finds every pinned commit. If the submodule's merged files
  differ from those reviewed, because its base moved meanwhile, the workspace is reviewed again
  first.

In a project of one repository, Factory never pushes a commit made inside a submodule: a branch
that moves a submodule to a commit made there, and not yet on the submodule's remote, blocks
before anything is published, naming the submodule. Push that commit from the submodule's own
repository first. A move to a commit the submodule's remote already holds publishes as usual.

## Deliver automatically

Factory can deliver your Ready items one after another by itself. Queue an item with **Queue** in
its Factory section, or when you create it; that adds the fixed label `autopilot`, and adding or
removing the label by hand does the same. With **Start queued items** on **Automatic**, the
default, Factory starts the next queued Ready item as soon as one can start: after a delivery ends
or blocks, after a Work change, after a main check and when the server starts. It starts the
highest priority first, then the oldest, up to the project's deliveries-at-once limit. Set it to
**You** to pause the queue; queued items keep their label.

A Ready item is an unblocked `todo` item nobody is working on, with no delivery in progress and
no result waiting on you. To queue only items in one status, such as a Jira project's "Ready for
Development", choose it in **Factory picks up items in** in the Jira or Markdown source's settings:
queued items in other to-do statuses then wait until you move them there. An item whose delivery ended is skipped until you
[act on its result](./work.md#when-work-on-an-item-ends), so nothing is delivered twice by
itself; queue or deliver a cancelled item again to put it back. An item with an open linked thread
waits until that thread is settled.

Nothing starts while the last main check failed or one is still running, while the limit is
reached, when Factory cannot read a Work source's whole list, or when two or more deliveries are
blocked for the same reason at the same stage, since a new item would likely block the same way.
A single blocked delivery does not hold the queue. When nothing starts, the queued item and the
Factory view's **Up next** say why. When a source or a task file in it holds the queue, Up next
names it, and for a file what is wrong with it, such as a merge conflict marker or an id another
file also uses; open the file from there to fix it. A delivery you start yourself is never held.

A scheduled task that calls `factory_deliver` with `next: true` also starts the next Ready item,
one per run, under the same holds. Automatic start replaces it for a backlog; keep one only for
another label or a prompt of your own.

## Start from the project assistant

The [project assistant](./composer.md#project-assistant) can turn an idea you agreed on into a
delivery, in two ways.

**Review and start.** **Review** on an idea in the assistant's **Ideas** list shows what starting
would capture and run: the title, goal, acceptance criteria and restrictions, each role's model
and options, the pipeline, the limits and any prompt overrides. You can edit the idea there.
**Start delivery** captures it in Work and starts one delivery. That delivery keeps what you
reviewed for good, across stops and resumes, as limits rather than permissions: withdrawing your
go-ahead or a provider dropping a model still stops it. Its rounds count for the whole delivery,
so resuming adds none. To give it more, review the idea again while it is stopped or blocked and
choose **Review and resume**. After it fails or is cancelled, only a new review starts another
attempt.

**Hand over.** Ask the assistant to capture the idea in Work, read the item, then tell it to go
ahead; it queues the delivery. Editing the item or recapturing it withdraws your go-ahead until
you give it again. The assistant's **Assignments** list shows where each delivery is, and the
assistant can stop, resume, retry or cancel it. It runs two assignments at a time on an
environment; one that waits shows **Waiting for a project assistant slot** and starts by itself
when a slot frees up. Agents on a handed-over delivery cannot start or message other work.

**Let a rater propose work.** A scheduled task bound to the project assistant's thread (keep the
same thread, not a fresh one) acts as a rater: ideas it saves there are marked **Proposed by the
rater**, and it can never give the go-ahead itself. With **Authorize the rater's proposals** on
**Automatic** in the pipeline settings, the assistant authorizes a rater's idea when it queues it,
as long as the project's limits allow another delivery. An idea that changes Factory's own checks
or settings, such as verify and check commands, reviews and which findings block, approvals,
merge and start gates, limits, permissions, runtime modes, Factory's own code or the rater's
rubric, still waits for you. Each idea and assignment says who proposed it and who authorized it.

Either way, approving a parent's plan and merging stay yours.

## Follow a delivery

The item's Factory section shows the delivery's status and what you can do now, then its
**Stages** in order with the current one marked. Each stage lists the attempts made for it, with
their outcome, time and tokens: sent, the share of those read from cache, and written. **Open
thread** opens the thread an attempt ran on, and its **⋯** menu copies its link or unlinks it. On
web and desktop the item's **Threads** section then lists only the threads no stage shows. Every place that names a delivery's stage uses the same
step names: a repair counts as the Verify or Review it answers.

Once the pull request is open, the section links it with a one-line summary of the change,
verify and review. An open pull request is not done: only a merge finishes it.

**Pending actions** lists what the delivery waits on and where each is decided. A permission is
only ever decided in its thread. If the provider's host refuses the delivery's mode, it runs
nothing and says so; see [permission modes](./permission-modes.md#when-a-hosts-policy-refuses-a-mode).

**Details** holds the delivery's record: the repair rounds it used and has left, the
largest context a run reached, and what model and options each role asked for and what the provider reported. Older messages in a thread stay as written; the section says what is
true now.

The delivery's status and the item's Work status are separate, and Factory never rewrites the
item's fields to match. The item's status changes by itself only to in progress when a delivery
starts (for a Markdown source with **Mark as in progress on start** on), back to To do when that
delivery is cancelled while the item is still in progress, and to done when its pull request merges
or the delivery finds the work already done.

An item whose work is already on its base branch needs no pull request. Its author can report
that instead of changing anything; Factory verifies the branch as it is and a reviewer checks the
report against the item. When both pass, the delivery ends done, the item is set done, and one
comment on it says where the work is. A report the reviewer refuses goes back to the author like
any review, and a second refusal blocks the delivery for you.

A delivery's agents can ask each other what a task, criterion, finding or change means; nothing
needs setting up. The question appears as a turn on the asked agent's thread, where it can read
but change nothing. An agent waits at most ten minutes for an answer, then carries on.

## When a delivery needs you

A delivery needs you when it is **Blocked**, **Waiting for you** or **Stopped**, or its pull
request waits for your merge. The item's Factory section gives the reason and what **Resume**
would do, so you can tell whether to resume, change something first, or cancel and deliver again.
Common reasons:

- **Verify keeps failing** with no fix round left. The section shows the end of the output and
  links to the verify setting. **Resume** runs the verify command saved at that moment.
- **Factory needs your decision.** The author or a reviewer found something only you can decide
  or supply, such as a choice the item leaves open or an asset only you have, and the section lists
  their questions. Press **Answer** to open the thread that asked and reply there: your reply is
  the answer, and the delivery runs again at once, from where it stopped. You can also comment on
  the item and **Resume**, or **Resume** without an answer. Committing what was missing yourself
  works too.
- **A review still requires changes** with no review round left, the same review came back on an
  unchanged commit, or the code changed during review.
- **Setup failed.** Fix the setup command or what it needs, then **Resume**.
- **A deleted thread.** It cannot come back; resuming goes on without it where it can and blocks
  again where it cannot.
- **A publish check failed.** See [What Factory will publish](#what-factory-will-publish).
- **GitHub refused the push for a missing token scope**, such as `workflow` for a change under
  `.github/workflows/`. The reason names the command that adds it, for example
  `gh auth refresh -h github.com -s workflow`. Run it, then **Resume**; until GitHub reports the
  scope, **Resume** leaves the delivery blocked without pushing. An item that names workflow files
  shows this as a note when its author starts, before any push.

**Factory** in the sidebar, the command palette, or the threads header on mobile opens a view of
every active delivery across projects and connected servers, with those that need you first.
Opening one takes you to its item; on web and desktop you can also resume, merge or change the
item's Work status from the row.
On web and desktop its toolbar narrows the view to one project and searches titles, keys and labels.
The view also lists what finished in the last 24 hours and names a project whose failed main
check holds its queue.

## When the pull request gets feedback

Factory watches the pull request on the author's thread. When a check fails, someone comments or
the branch starts to conflict, that thread wakes, and Factory treats the agent's answer as a round
of the delivery: it verifies the branch again, a new reviewer checks it, and only then is the
commit pushed to the same pull request. Rounds count against the delivery's limits and block like
any other. Comments from the account that opened the pull request start no round, and neither do
turns you send on the thread yourself.

With [SonarQube connected](./project-settings.md#sonarqube), a failed quality gate is a failing
check, and the round's reviewer does not approve over the issues SonarQube still flags.

If T3 Code can no longer watch the pull request, for example after too many comment-only updates
or on an archived thread, the delivery blocks; **Resume** watches it again.

## When the pull request merges or closes

A merge made in T3 Code, or by Factory when the pipeline merges automatically, marks the item done
when it lands. A merge made on the host follows the Work source's **Close the item when its pull
request merges** setting, off by default; until the item is marked done it waits on you as
**Merged**. When Factory merges, it waits for every review to pass and merges the commit they
judged. If the base branch moved, it first merges in the latest changes and verifies again, and a
conflict sends the author a turn to resolve it. A project's deliveries merge one at a time. If the
host refuses the merge, for example over a required check, the delivery blocks: merge it yourself
or **Resume**.

After the merge, Factory [cleans up](#what-a-delivery-leaves-behind) the delivery's worktree and
branches. It settles the delivery's idle threads, except ones you wrote in since its last turn, and archives
them a week later; **Settings → Archive** brings them back. A
[SonarQube backlog](./work.md#sonarqube) item finishes only once an analysis of the main branch
stops reporting its issues, within half an hour, or the delivery blocks.

Closing the pull request without merging cancels the delivery. The item stays open and leaves
the queue until you queue or deliver it again.

## Stop, resume or cancel

- **Stop after this stage** lets the current stage finish, then stops before the next one.
  **Resume** while it is still stopping takes the stop back.
- **Resume** on a stopped or blocked delivery checks its branch and verifies it again before going
  on, unless all that is left is opening the pull request. It gets a fresh set of repair rounds,
  unless you reviewed it before starting. A delivery blocked because its branch did not settle
  goes on by itself once a later turn in its author's thread commits the work. A merge blocked
  because Factory could not read the base branch is tried again by itself, as Resume would,
  5 minutes after it blocked, then 15 and 30 minutes after each new block; after the third it
  waits for you. Resume or cancel it yourself at any time.
- **Cancel delivery** asks first, then interrupts the delivery's agents and ends it, and the item
  leaves the queue. What becomes of its branch is
  [the project's choice](#what-a-delivery-leaves-behind). An open pull request stays open, and so
  does its branch.

A done or cancelled delivery does not reopen. Deliver the item again instead; the new delivery
gets a branch of its own, named like the first with `-2`, `-3` and so on added.

## What a delivery leaves behind

Each project decides under **After a delivery** in its Factory settings:

- **Delete the remote branch after merge** and **Delete the local branch after merge** are on.
  GitHub can delete merged branches by itself too, with **Automatically delete head branches** in
  the repository's settings there. The two work together.
- **Remove the worktree** is on.
- **A cancelled delivery's branch** stays on the machine, unpushed. Once the item is done, Factory
  deletes it if its commits are merged or on the remote; otherwise it stays until you delete it.
  **Push** also pushes it when you cancel, after the same checks as a pull request. **Delete**
  deletes it here and on the remote, merged or not.
- **Propose old branches for deletion** lists unmerged leftovers under **Clean up merged…** once
  they are that many days old. Leave it empty for never.

Whatever the settings say, Factory keeps a worktree with uncommitted changes or a thread working in
it, the branch checked out there, a branch with an open pull request, and commits that were never
pushed. The delivery says what became of its branch. A branch Factory could not delete yet is tried
again as later deliveries finish, which is also when a parent item's own branch goes once you have
merged it. Branches from before you had these settings wait for you in
[Branches and worktrees](./project-settings.md#branches-and-worktrees).

## Customize prompts

To replace the rules of an agent's prompt, put a Markdown file in `.foredeck/factory/prompts/` in
the project's checkout: `plan.md`, `author.md`, `review.md`, `fix-verify.md`, `fix-review.md`,
`fix-commit.md` or `integrate.md`. Factory reads the project's checkout, not the delivery's
worktree, for each new turn. Only the rules change; the item, commit and findings facts, the
required fields and the server's checks stay. A file that is empty, unreadable, not UTF-8 or over
64 KiB blocks the delivery; fix or remove it and **Resume**. A delivery you reviewed keeps the
files you reviewed, and blocks if they change.

## What Factory will publish

A delivery works on a branch named `feature/<item key>-<title>`. Its pull request gets a
Conventional title such as `feat(export): fd-7k3qa2 Add the export button`, with the type and
scope from its commits and the summary from the item's title. The item stays as you wrote it.

Before every push and pull request, Factory checks the branch prefix (`feature/`, `bugfix/`,
`chore/` or `docs/`), the name the branch lands on at the remote, every commit's message and
identities, and the title and body. It refuses malformed subjects, AI tool names and generated
attribution, including a trailer a commit hook added; human co-authors, sign-offs and task
references are fine. It pushes only to the URLs it checked, which needs Git 2.46 or later on the
environment. Factory never rewrites a commit or renames a branch: when a check fails, nothing is
pushed and the delivery blocks saying what failed. Correct the commit, remote, Git version or item
it names, then **Resume**; a failing commit from before the delivery needs fixing on its base
branch, then a new delivery. Once a pull request is open, Factory checks what the host saved and
blocks if the title, body or branch differ; correct it on the host, then **Resume**.

Factory also posts a comment on the Work item when a delivery blocks or waits for you, when the
pull request opens or a feedback round updates it, naming the commit that passed verify and review,
when a child item's commit is approved, and when it is merged, closed or cancelled, so the GitHub
issue, Jira issue, Sentry issue or task file shows how it went. For a SonarQube item the comment goes on one of its open issues. Factory sends no
notifications.

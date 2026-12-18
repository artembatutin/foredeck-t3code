# Work

Work keeps one list of the things you want done in a project and lets you or an
agent act on them. Items come from **Work sources**: a folder of Markdown task
files in the repository, a GitHub repository's issues, a Jira Cloud project's
issues, Sentry issues, or a SonarQube backlog. Agents read and update the same items through the
`work_*` tools, and a thread started from an item stays linked to it.

## Open Work

Choose **Work** in the sidebar, **Open Work** in the command palette, or press
`mod+shift+u`. Inside Work and Factory the sidebar keeps Work, Factory and
Settings beside **Back**. **New work item** in the command palette opens Work
with its **New item** dialog on the project you used last.

On web and desktop, Work opens on your projects. Each shows its sources and how many of its open
items need you, are in progress and are still to do, counted as its list groups them; a count
ending in `+` has more items than Work reads by itself. A source that needs a token says so there.
Choose a project to see its items from every source, in the layout you used last. The project menu at
the start of the toolbar switches project and shows how many items need you in each; its **All
projects**, or Escape when no item is open, takes you back. With only one project, Work opens it
directly, and a link to a project or an item opens that project. The mobile app picks the project
from a menu instead.
A project's items are one list, grouped by whose move it is: **Needs you**, **In progress**,
**Queued**, **Not started** and **Done**, each header with its count. Done starts folded and reads
its items only when you unfold it. A search or filter keeps the groups, each counting
its matches, and opens a folded one that holds the only matches. The arrow keys move between items and
Enter opens one; F2 or a double-click renames it, and clicking its round mark changes its status. A row is marked when its item waits on you: a
linked thread needs your input, its last run or delivery finished, failed or
stopped, or a thread or delivery worked on the item and none is open while it is in progress. Select an item to read, edit, comment, change its status, start
work on it or link a thread. **Add to prompt** opens a new thread in the item's project
with a reference to the item in the composer. If an item changes while you edit
its title or description, Work keeps your edit and shows the current version so
you can reapply your edit or discard it.

**Add link** in an item's panel adds a parent, a blocker, or an item this one blocks: choose
which, then type part of a key or title and pick from the source's items. Each pick is saved at
once; a parent picked replaces the one there. The × on a link's chip removes that one link.
Adding or removing a **Blocking** link changes the other item's **Blocked by**, so it is offered
only where the source lets you change blockers. On mobile, the **Parent** and **Blocked by** rows
open the same search and remove; **Blocking** is shown there but changed from the other item.

An item's panel shows its latest 50 comments; **Show older comments** loads the ones before
them and keeps your place. On web and desktop a reply is set in under the comment that began its
conversation: one that quotes an earlier comment, or opens by mentioning its author. **Reply** marks the comment you are answering: a **Replying to** line
above the comment box names it, and its × (or Escape in an empty box) cancels the reply. A reply
answers one comment, so Reply on another moves it there. GitHub and Jira have no threads, so a reply
is sent as an ordinary comment that starts with the first lines of the one it answers, quoted under
its author's name. In GitHub and Jira sources a comment your
account wrote has **Edit** and **Delete**; Delete asks first, since it cannot be undone, and an
edited comment says so. Comments Work posted itself, such as a thread's result or a Factory
update, stay as posted. A Jira comment Work cannot show in full, such as one with a table, is
edited in Jira, and Markdown notes are only ever added.

Type `@` in the comment box to mention someone: GitHub and Jira sources offer their people as you
type, and choosing one mentions them, so the tracker notifies them. A Jira mention shows as the
person's name, and editing the comment keeps them mentioned. Markdown notes have no people, so a
name you type there stays plain text.

**Start** is the one place work on an item begins, and it offers three choices: **Break down**
[proposes child items](#proposed-items) to review, **Deliver** hands the item to
[Factory](./factory.md), which writes, verifies and reviews the change on its own branch, then
opens a pull request, and **Thread** starts an agent you follow and steer. Start opens on Break down
for an epic or an item that already has children, otherwise on Deliver where the item can be
delivered, otherwise on Thread; a choice the server does not support is not offered. For a thread,
tick **Plan first** to have the agent plan and ask before it changes files, and choose where it
works and any extra instructions. Start names the model the thread runs on, the project's default;
a project without one asks you to choose the model there, for that thread, and never picks one
itself. While a thread on the item is open, **Continue** returns to it, and a second attempt or a delivery still starts
from **Start**. While Factory is delivering the item, or the item is queued for it, the item's
**Threads** section only lists its threads, which still open on click: **Continue**, **Start**,
**Add to prompt** and **Link to a thread** come back when the delivery ends, and so does
**Unlink** on the threads Factory started. Once a delivery's threads have all settled, they fold
under one **Settled** line that says whether it was delivered or cancelled. A project's first delivery is set up there too: Start asks for a
missing verify command or author model and saves it as it delivers. Where the project's Factory
[starts items automatically](./factory.md#deliver-automatically), the item's Factory section
offers **Queue** on a `todo` item and says what a queued item is waiting for.
The list shows queued items under **Queued** in the order Factory will start them, each
saying its place; an item another item blocks comes last, after that item.

Search by title, label or key. Typing an item's key, such as `PROJ-12` or `12` in a Jira project,
`#123` or `123` in a GitHub repository, or a task's id in a Markdown folder, lists that item first,
whatever its status and whatever filters are on.

**Filters** narrows the list by:

- **Assignee**: **Me**, a person you find by name, or **Unassigned**. **Me** uses the signed-in
  GitHub or Jira account, or the Sentry token's; Markdown sources have free-text assignees, so they
  offer only **Unassigned**. A person is found in one source, so with several sources pick the one
  to search first.
- **Type**: every issue type of the Jira project, whatever else is filtered. A type with no item in
  the list is greyed out.
- **Status**: a Jira project's own statuses, such as In Review. The statuses the listed items have
  come first; the others are under **All statuses**.
- **Fix version**: a Jira project's versions, unreleased ones first and released ones under
  **Released**. See [Releasing a version](#releasing-a-version).
- **Labels**: items carrying every label you add.

Each applied filter shows as a chip under the toolbar and can be removed on its own. A source that
cannot apply a filter is left out of the list while that filter is on, and Filters offers only what
the project's sources can apply. Once the whole list is read, Type and Status show how many of its
items have each. Mobile keeps its label and **Assigned to me** filters.

Type in the field at the top of Filters to find a status, version, type or assignee: every section
keeps only what contains the text, folded ones included. The arrow keys and Enter pick a row;
Escape clears the text, and a second Escape closes the menu.

A project keeps its filters, search and sort while the app is open: go to **All projects** and back,
and they are as you left them. **Clear filters** clears its filters and search.

Sort the list by last update, creation or priority. It keeps its order while you edit items,
until you refresh or change a filter.

A Jira item shows and sets its project's own priorities, such as Blocker, Major or Trivial, in
the order the project lists them, and sorting by priority follows that order. Markdown and GitHub
items use High, Medium and Low.

### Board

**List** and **Board** beside the search field switch how Work lays out the project. The choice is
remembered on the device and kept in the page's link, so a shared link opens the same layout. The
board has one column per status of the project's sources, in the order of their workflow: a Jira
project's own statuses, a Markdown source's [own statuses](#statuses-of-your-own) beside Work's, or
To do, In progress, Done and Cancelled for sources without names of their own. A status two sources share, by name and meaning, is one column. To pick which statuses get a
column and in what order, use **Board columns** in the source's settings: drag or step a row to
move it, remove it to hide the column, and **Add column** to bring one back. A filter's status
list follows the same order. Done and cancelled columns start
folded and read their items when you open them. Search and **Filter** narrow the board as they
narrow the list, except by status: the board shows every status, so it has no status filter. While a search or filter is on, a done or cancelled column that holds a match opens by
itself, and folds again when you clear it unless you had opened it.

The board takes the whole width and height of the Work area, and its columns share that width. A
column with no cards narrows to its name and count, and widens again while you drag a card over it.
**Load more** sits at the foot of the column it fills: done items' at the foot of Done. The board is
on the web and desktop apps; the mobile app shows a project's Work as the list.

Drag a card to another column to change its status, or use the card's **Move to** menu. From the
keyboard, focus a card's handle, press Space, move between columns with the arrow keys and press
Space again. A Jira card, or a Markdown card of a source with statuses of its own, moves by the transition that leads to that status; when none does, or that
transition needs fields Work cannot fill, the card goes back and Work says why. A move can carry a
comment when the workflow asks for one: when Jira refuses a move for a missing comment, choose
**Move with a comment**, type it and choose **Move**; the comment is added with the transition. When several
transitions lead there, you pick one. While you drag, columns the card's source does not have are
dimmed. Every move offers **Undo**, as a status change in the item's panel does; it puts the card
back in the exact status it left, and asks you to pick only when several transitions lead there. A connection
without Work write access sees the board but cannot move cards. A server from before the board
shows one column per Work status.

A change made outside the app shows up by itself: a Markdown file as soon as it is saved, a
GitHub, Jira, Sentry or SonarQube item within about two minutes. That covers an item queued for
Factory by labelling it on the host.

A project without sources starts with **Use .foredeck/work**, which adds a
Markdown source on the `.foredeck/work` folder of its repository in one press;
**New item** then writes the first task there. **Open Work sources settings** (on mobile,
**Open project settings**) opens the project's settings at **Work sources**,
where you add a GitHub repository, a Jira project, Sentry issues or another
folder. Each source there also has **Close the item when its pull request
merges**, off by default; see [When work on an item ends](#when-work-on-an-item-ends). In a
thread, the details panel lists the thread's linked items; use **Link work item**
there or in the command palette.

On mobile, open **Work** from the **Foredeck** menu in the threads header (iOS) or
toolbar (Android). It shows the same groups, and the **Assigned to me** choice is remembered on the device. An item's **Details** rows change its status,
priority, assignee, labels, fix versions and relationships, and a Jira item that tracks time has
a **Time** row (see [Time](#time)). A comment's **⋯** menu has **Reply**, which opens the comment
box under the comment it answers, and **Edit** and **Delete** for your own, by the same rules as on
desktop, and **Show older comments** at the top of the list loads earlier ones. **Start** offers the same three choices
and opens on the same one, and stays beside **Continue
thread** while a thread on the item is open. While Factory is delivering the item or it is queued,
neither shows and the item's threads offer no Unlink for those Factory started. Other actions are
in the item's menu. Threads show their linked
items above the conversation, where **Link Work item** adds one. A thread with
[proposed items](#proposed-items) shows **Proposed items** there too: tick the ones you want,
tap one to read or edit it, and **Create** makes them; reorder them and change what they come
after on web or desktop. **Settings →
Projects & threads → Overview** manages a project's Work sources.

If Work says the connection cannot read it, this device was paired before Work
existed. Pair it again from a session that has Work access.

## Task files

A Markdown source is a folder in the project's main checkout, `.foredeck/work`
by default. Each task is one file such as `fd-7k3qa2-add-jira-sync.md`. The file
name is only a hint; the `id` in the frontmatter is what identifies the task, so
renaming a file keeps its links.

```markdown
---
id: fd-7k3qa2
title: Add Jira sync for the Work module
status: in_progress
priority: high
labels: work, jira
assignee: artem
parent: fd-2m9x4c
blocked_by: fd-9ab3de, fd-2m9x4c
created: 2026-10-20T09:15:00Z
updated: 2026-10-20T11:02:00Z
---

Free Markdown. Checkboxes are just Markdown.

## Notes

- 2026-10-20T10:40:00Z (claude) Mapped ADF to Markdown.
```

- `id`, `title` and `status` are required. `status` is one of `todo`,
  `in_progress`, `done` or `cancelled`, or the id of one of the source's
  [own statuses](#statuses-of-your-own).
- Every field is a single line. Lists (`labels`, `blocked_by`) are
  comma-separated.
- A task is **blocked** while any task in `blocked_by` is not done or cancelled.
  Blocked is shown, never stored.
- Comments are lines under `## Notes`; a comment's later lines are indented
  four spaces under its first. Work appends them; it never edits or removes old
  notes, and saving a body keeps the file's notes. Change a note in your editor.
- A file that cannot be read cleanly (broken frontmatter, a duplicate id, an
  unknown status) is shown as read-only and never rewritten. Fix it in your
  editor.

There is no delete. Set a task to `cancelled`, or remove the file yourself.
Task files are ordinary repository files: commit them like any other change.

### Statuses of your own

A Markdown source can name up to 12 statuses beside Work's four, such as In review. Edit them under
**Statuses** on the source's row in **Work sources** (web and desktop): give each a name, an id of
lowercase letters, digits and underscores (taken from the name when left blank) and the Work status
it counts as, and order the list as the board should show it. Work's four always stay, under their
own names.

A task file carries the id as its `status`:

```markdown
---
id: fd-7k3qa2
title: Add Jira sync for the Work module
status: in_review
---
```

It reads as an item of the Work status the status counts as, shown under its own name. The item's
status menu, the board's columns and agents' `work_set_status` offer every status of the source. A
status the source does not name leaves the file read-only. **Save** refuses to remove a status task
files still carry and says how many; move them first. What Work does by itself still uses its own
four: a thread started on a `todo` item marks it `in_progress`, and a merge or **Mark done** sets
`done`. A client or server from before this shows such an item under the Work status it counts as.

## GitHub Issues

A GitHub source lists one repository's issues. It uses the same GitHub
credential as pull requests (**Settings → Source Control**, then `GH_TOKEN`,
then `gh auth login`), so issues and pull requests share one rate limit. A
fine-grained token needs **Issues: read and write**, **Metadata: read** and
**Pull requests: read** on the repository; a token made for pull requests alone
may not be able to change issues.

GitHub issues are open or closed, so Work shows them as **To do**, **Done** or
**Cancelled** (closed as not planned or duplicate). They have no in-progress
state; a linked thread shows that work is happening. Labels, the assignee, the
title, the description and comments can be changed from Work; sub-issues and
dependencies are shown but changed on GitHub. A transferred or deleted issue
shows as not found; unlink it from its threads.

## Jira Cloud

A Jira source lists one Jira Cloud project's issues. Add it with the site URL
(`https://your-site.atlassian.net`), the project key, your Atlassian email and an
**unscoped** API token from your Atlassian account settings. The token stays on
the server and is shared by every source on the same site and email, so a second
project on that site does not ask for it again. **Remove token** forgets it for
all of them; a source without a token shows that it needs one. Jira Data Center,
scoped tokens and Atlassian sign-in are not supported yet. Tokens expire on the
date you chose when creating them; when one does, use **Replace token** on the
source. Work checks the new token before saving it for every source on that site
and email, so nothing needs to be disconnected.

When one Jira project holds tickets for several repositories, give each project's
source a **Label**: it lists only the issues with that label, and issues created
there get it. An issue opened by key, such as an epic without the label, still opens.

Work shows Jira's own status name and maps its category to **To do**, **In
progress** or **Done** (**Cancelled** for resolutions such as Won't Do or
Duplicate). Changing the status applies the Jira transition that reaches it; when
several do, Work lists them to choose from, and transitions that need extra fields
are done in Jira. Descriptions are shown as Markdown; content Work cannot show,
such as tables, appears as a placeholder, and such a description is edited in
Jira so nothing is lost. **Blocked by** lists the issues that block an issue
through Jira's "Blocks" links; changing it adds or removes those links, and other
links are left alone. Blockers must be issues of the same project. Each issue shows its type, such as Epic or Bug, beside its key.

On web and desktop, **New item** on a Jira source also offers **Type**, **Estimate** (written
like `1d 4h`) and **Fix versions**, all optional. Left at **Project default**, the issue is a Task
where the project has one. With the list filtered by one type or one fix version, the dialog
starts with it chosen. The fix versions and estimate are set just after the issue is created; if
either cannot be set, the issue is still created and a notice says which one is missing.

A Jira source can also move its issues on your board by itself. Under **Close the
item when its pull request merges** on its row in **Work sources**, name a status
for each moment you want: when work starts (an **Implement** thread or a delivery,
never **Scope**, **Plan** or **Break down**), when a pull request of its thread or
delivery opens, and when that pull request merges, in place of Done. The fields
suggest the project's status names, and **Save** refuses a name the project does
not have. A blank field leaves that moment alone. Work moves an issue only through
the one transition that leads to the named status from where the issue is; when
there is none, several, or one that needs fields, it leaves the issue where it is
and says why on the item's waiting result. An issue someone moved in Jira since
Work last moved it is left alone too. The mobile app shows these statuses; change
them from the web or desktop app.

Agents can read the Confluence pages of the same site that an issue links to, through
the same token and read-only; tables on those pages come through as rows. The token
needs permission to view the page, and a page it cannot read is reported by name.

### Time

In a Jira project that tracks time, an item's panel has a **Time** section: what
was logged against the original estimate and what is left, such as `3h logged of
1d, 5h left`, with a bar and the latest 20 work logs, newest first. **Log time**
records a duration written like `1h 30m` for a day, today unless you pick another,
with an optional note, and Jira takes it off the remaining estimate; an item with
no estimate stays without one. Its toast offers **Undo**, which deletes that log and
puts the remaining estimate back as it was. The **+15m**, **+30m**, **+1h** and **+2h** buttons log
that amount for today in one click, with the same **Undo**; open **Log time** for another day or
to add a note. A log your account wrote has **Edit** and
**Delete** in the list. Edit turns the row into its time, day and note; on **Save** Jira
moves the remaining estimate by the difference, and the toast's **Undo** puts the old values
back. Delete asks first, then gives the log's time back to the remaining estimate. Logs by
other people are read-only. **Add estimate**, or the pencil beside the total, sets the original
estimate in the same form, and **Clear** removes it. Beside it, **Remaining** holds the time
left; change it after a re-plan and Save sets Jira's remaining estimate to it. Either change
offers **Undo**, which puts both back as they were. Agents see the three totals
when they read an item but never log time: work logs are your own record. On
mobile, the item's **Time** row shows the three totals and opens a sheet with the work logs,
where you log time for today or one of the six days before it, with the same **Undo** and
deleting of your own logs; edit a log or set the estimate on desktop or web.

### Fix versions

A Jira item's panel has a **Fix versions** row, and list rows and board cards show
the versions after the item's labels. **Add version** lists the project's unreleased
versions, those with a release date first and nearest date first, and narrows them as you
type. When no version has the name you typed, the list ends with **Create** and that name,
which opens a short form: check the name, give it a release date if you like, then press
**Create** to create the version in the project and add it to the item, or **Cancel** to go
back to the list. The new version shows dimmed on the item until it is added. Remove a version with its **×**; the toast offers **Undo**, which
adds back just that version. Agents add and remove an item's versions by name, but
only versions the project already has, and never create one. On mobile, the item's
**Fix versions** row opens a sheet to add, remove and create versions; there **Create**
makes the version at once, without a release date.

#### Releasing a version

Filter by one fix version and a line above the list or board names it, its release date
and how many of its items are done. Sources without versions list nothing while the filter
is on.

**Release** asks first and says how many items are still open. Its **Release date** starts at the
version's own date, or today when it has none, and you can change it. Open items stay in the
released version unless you choose **Move them to** and pick another unreleased version.
**Unrelease** puts a released version back among the unreleased ones; tick **Clear its release
date** to remove the date as well. The box starts ticked when Work dated the version as you
released it in this session. **Edit** renames a version or changes its release date. These buttons show only where you
may change Work items; agents cannot release, rename or create versions.

## Sentry

A Sentry source lists the issues of one or more projects of a Sentry organization, so an
error can be handed to a thread or to Factory like any other item. Add it with the
organization slug, the project slugs, and an auth token with the `org:read`,
`project:read` and `event:read` scopes; add `event:write` to let Work resolve issues,
assign them and add notes. Without it the source still reads, and **Test** says it is
read-only. The site is `https://sentry.io` unless the organization lives on a region
(`https://de.sentry.io`) or on your own Sentry, which must use https. The token stays
on the server and is shared by every source of that site and organization; **Replace
token** and **Remove token** apply to all of them.

**Issue search** is a Sentry search and starts as `is:unresolved`; **Environment**
narrows the list and the event shown to one environment. Change these and the stack
frame path prefix later on the source's row in **Work sources**, in the web client:
**Save** applies them, and items and their linked threads stay as they are.

Each issue shows its short ID, level, event and user counts and culprit. Its
description is built from the latest event: the exception, the frames in your own
code, the release, environment, a few tags and the last 20 breadcrumbs. Email and IP
addresses are replaced, and the event's user, cookies, request headers and request
body are never included. Set **Stack frame path prefix** to the part of a frame's path
that is not in the repository (`/app/`, say), so an agent reads `src/checkout.ts`
rather than `/app/src/checkout.ts`.

**Done** resolves the issue in the next release, or resolves it at once in a project
that has no releases; **Cancelled** archives it and **To do** unresolves it. Sentry has
no in-progress status. Comments are added as notes. Issues are not created or edited
from Work.

A thread started on a Sentry issue puts `Fixes <short ID>` in its pull request's
description, which is how Sentry links the fix to the issue.

## SonarQube

A SonarQube source lists a filtered backlog of the main branch's issues, such as blocker and
high-severity security issues, so they can be handed to a thread or to Factory. It reads through
the project's [SonarQube connection](./project-settings.md#sonarqube) and its token, so connect
the project first; the source itself has no address or token. Add it from the web client.

Filter by **Severities** (`BLOCKER`, `HIGH`, `MEDIUM`, `LOW`, `INFO`), **Software qualities**
(`SECURITY`, `RELIABILITY`, `MAINTAINABILITY`), **Rule keys** and a **Path filter**: a folder, or
a glob such as `src/**/*.ts`. An empty filter matches everything. Change a filter later on the
source's row, with **Save**; a project keeps one backlog per set of filters.

Each item is one rule in one file, however many times the rule fires there, and lists every
issue's line and message with the rule's guidance. Work reads at most 2,000 issues per list; a
larger backlog shows what it read, so narrow the filter.

SonarQube decides when an item is done: it turns **Done** once an analysis of the main branch no
longer finds its issues, and cannot be marked done by hand or closed on merge. **Cancelled** accepts the open issues
and asks for a reason, which is posted on each one in SonarQube; **To do** reopens them. Only you
can accept or reopen, not an agent. Comments are added to one of the item's issues.

## Threads started from an item

Starting a thread from an item opens a new thread in the item's project with the
item, its recent comments and instructions in the first message. It works in one of these modes:

- **Implement**, a **Thread** without **Plan first**, does the work and opens one pull request for it.
- **Plan**, a **Thread** with **Plan first**, writes a plan and stops to ask.
- **Break down** reads the item and [proposes its child items](#proposed-items)
  for you to review; nothing is created until you choose. It always works in the
  project checkout and leaves the item's status alone. Servers that do not
  support it do not offer it.
- **Scope** investigates and replies with a plan without changing files. Start no longer offers
  it; an agent can still start it with `work_start_thread`.

An **Implement** or **Plan** thread in its own worktree starts where a Factory delivery of the
item would: see [Start a delivery](./factory.md#start-a-delivery). An item with a parent starts
on its parent's branch, named by the project's **Parent branch pattern** setting, and its pull
request goes there.

The thread is linked to the item. Starting again while that thread is still open
returns the same thread; choose to start another one only when you want a second
attempt. Settling the thread hides the link, and un-settling it brings the link
back as it was. Deleting the thread removes the link for good; unlinking keeps the
thread.

When the thread's run ends and nothing more is running, Work posts one comment
on the item saying how the run ended, with the thread's pull request when it has
one. The comment stays on the item after the link is gone. It is posted once per
linked thread, not after every turn; a pull request that appears later gets one
more comment. SonarQube items and **Break down** threads get no such comment, and
deliveries are [commented on by Factory](./factory.md#what-factory-will-publish)
instead.

When **Mark as in progress on start** is on for a Markdown source (the
default; change it on the source's row in **Work sources**), a `todo` task moves to `in_progress` when an **Implement** thread or
its Factory delivery starts, unless someone changed the task while it was
starting. A **Scope**, **Plan** or **Break down** thread changes no file, so it
leaves the task `todo`. A cancelled delivery moves the task it started back to `todo` if it is
still `in_progress`. **Send
update to thread** appears when the item's title or description changed after its
thread started, and opens the thread with a note added to its draft; anything you
had already typed there stays. Comments, status and assignee changes do not show
it, since they do not change what the thread was asked to do.

## When work on an item ends

When a thread's run or a Factory delivery of an item ends, the result waits on
you. The item says so at the top: finished, failed or stopped, with **Mark
done** after a run that finished and **Move back to To do** after one that
failed or stopped on an item in progress. After a **Scope** or **Plan** run
finished, the plan is ready but the work is not done, so the line offers
**Start** instead of **Mark done**. After a **Break down** run finished, the line
reads **Items proposed** and opens the thread with the proposal, never offering
**Mark done**; closing the proposal, or creating every item in it, ends the hold
like **Dismiss**. A **Break down** run that ended without proposing anything
says so instead and offers **Start**, to continue it or start another. While the run's thread is still open the line
opens that thread; once the thread is settled, archived or deleted, or after a
delivery ended, it offers **Dismiss** instead. A cancelled delivery shows no line
here: its Factory section says the item is out of the queue and offers **Queue
again** or **Deliver again**. Both status changes and
**Dismiss** can be undone for 15 minutes, and Undo puts back the result that
waited, so the item is held again. A status change undoes only while nobody else
has changed the item since; otherwise Work tells you and changes nothing. Once a
thread or delivery started on the item, Undo restores only the status.
Removing a label offers Undo too, which adds back just that label. Undo shows
at the bottom of the item's panel and goes away when you open another item. A
toast with Undo stays at least ten seconds, and stays while the pointer is on it
or it has focus; on the board, its time starts once the board has scrolled to the
card. For thirty seconds after your latest change, even once its toast has gone, `mod+z` in Work
undoes it when no text field has focus; rebind it as **Work: Undo last change** in Keybindings.

Until you act, the item is held: it does not show under **Not started**, and
nothing delivers it again by itself, neither
[automatic or scheduled start](./factory.md#deliver-automatically) nor the project
assistant. This holds whether or not its thread is still open; settling or
deleting the thread does not free the item. Any of these ends the hold:

- changing the item's status yourself, or anyone setting it done or cancelled;
- starting a thread on it, or **Deliver**, **Deliver again** and **Deliver now**;
- **Queue** in the Factory section of an item whose delivery was cancelled,
  which works like **Dismiss**;
- **Dismiss**, offered once no open thread carries the result, which leaves the
  status alone and returns a `todo` item to **Not started**. A SonarQube item, which
  cannot be marked done by hand, offers only this, so settle its thread first.

An agent you ask to start or deliver a named item does so as you would; only
deliveries nobody named skip a held item. An item closed in its own tracker
stops being held within a few minutes.

By default nothing closes an item by itself. Turn on **Close the item when its
pull request merges** for a source, when you add it or later on its row in
**Work sources**, and Work closes an item when a pull request of its thread or
delivery merges:

| Source        | What closing does                                                                                                                                                      |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Markdown      | Sets the task's status to `done` in its file.                                                                                                                          |
| GitHub Issues | Closes the issue as completed.                                                                                                                                         |
| Jira Cloud    | Moves the issue to Done, only when exactly one transition leads there; to the status named for a merge instead, when the source names one ([Jira Cloud](#jira-cloud)). |
| Sentry        | Resolves the issue.                                                                                                                                                    |
| SonarQube     | Nothing: SonarQube closes an issue on its next analysis.                                                                                                               |

It closes only on a merge, never on a pull request closed without merging, and
only for a pull request linked to the item's own thread (not another pull
request of its stack) or opened by its delivery. It closes only while the
result still waits on you: once the item's status changed, here or in its
source, or you dismissed the result or started again on the item, the merge
changes nothing. A pull request that merged before the run began closes
nothing either. Turning the setting on applies to merges from then on: items
already waiting stay as they are. Settling the thread first changes nothing:
a pull request merged afterwards still closes its item, within a few minutes.
When the source refuses, as Jira
does with several transitions to Done, the item stays open with **Mark done**.

## Agents

Agents in your threads, scheduled tasks and outside MCP clients reach Work
through these tools:

| Tool                 | What it does                                                                                                                                                 |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `work_list`          | Lists a project's items, newest first, or one's children; narrows by assignee, issue type and status where the source can; a key lists its item first.       |
| `work_read`          | Reads an item; `withParent` adds its parent's description, `withDocuments` its linked pages and the tool that reads them; a Jira item lists its child types. |
| `work_read_document` | Reads a Confluence page an item links to, as Markdown.                                                                                                       |
| `work_create`        | Creates an item; in Jira, of a named type and with an original estimate such as `1d 4h`.                                                                     |
| `work_update`        | Changes title, body, priority, labels, assignee, parents; in Jira, adds and removes fix versions the project has.                                            |
| `work_set_status`    | Sets the status.                                                                                                                                             |
| `work_comment`       | Adds a comment, signed with the agent's name.                                                                                                                |
| `work_link_thread`   | Links or unlinks a thread.                                                                                                                                   |
| `work_start_thread`  | Starts a thread from an item in the agent's own modes: implement, plan, scope or breakdown.                                                                  |
| `work_propose_items` | Proposes items for you to decide on, creating none; in Jira, each can carry an estimate such as `4h`.                                                        |

Agents deliver an item through Factory with `factory_deliver`; see
[Factory](./factory.md#start-a-delivery).

A plain request such as "plan PROJ-12" is enough: the agent reads the item with its
parent and linked pages and ends with a list of proposed items for you to create.
It writes no items in its reply or in files. Agents propose the fewest items that
can each be reviewed and shipped on their own, each changing one deployable
component, with its tests, docs and schema or configuration steps in its acceptance
criteria rather than in items of their own.

An agent names an item by the reference in its prompt
(`<source id>:<item id>`), by a key such as `fd-7k3qa2`, or by its URL.

Agents in plan mode, and outside clients you approved as read-only, can only
read. Other agents can update items and start threads, but never with broader
permissions than their own, on the project's default model or else their own, and never change source settings. An agent that
lists or reads items is told what each one waits on you for, by the same rule as
the marks in the list. An agent sees at most 16,000 characters of a body, so it
cannot replace a longer one; edit that item in its source. An agent's item body or
comment that names a file by its full path in your checkout is refused, so items name
files relative to the repository root and never show your folders to your team.

### Proposed items

When an agent plans several items, such as the tickets of an epic, it can
propose them with `work_propose_items` instead of creating them. The list waits
in its thread: you edit titles, descriptions, types, order and dependencies,
choose which ones to create, and create them in one go. Each is made in the
order its dependencies need, under the parent the agent named, and blocked by
the items it depends on. Each also gets the parent's labels besides its own,
except the label that queues an item for Factory and a Jira source's repository
label. In a Jira project that tracks time, an item the agent estimated is
created with that estimate as its Original estimate. On web and desktop each row
shows its estimate, and **Edit** changes or clears it, written like `1d 4h`. An
item whose create fails says why, and the items that depend on it wait; creating
again picks up where it stopped and never makes an item twice.

When a Jira project is split across repositories by [label](#jira-cloud), Break down
names each label and its project, and asks for each item to carry the label of
the repository it changes. An item carrying another source's label is created
with that label only, so it is listed, and delivered, in that label's project.

The list shows as a card above the thread's composer, one line per item; tick
the rows you want. Click a title to open that item beside the thread, in the
right panel, where you read its description at full height, step through the
list with **Previous** and **Next**, and **Edit** it. Edits there belong to the
same list as the card. **Save** keeps your edits, and **Create** saves them and
makes the ticked rows that have no item yet. A created row shows its item's key,
which opens it in Work. **Ask for changes** sends the agent the list as you have
it, with the saved prompts you pick and a note on what to change, without
touching your composer. **Close** puts the list away, asking first if ticked rows
were not created. If the agent proposes again while you are editing, the card
lets you keep your edits or take the new list.

A thread has one open list. When the agent proposes again, the items not created
yet are replaced and the created ones stay. The list closes when you close it or
once every item in it exists. Agents in plan mode can propose too, since nothing
reaches your source until you create.

To keep agents from editing task frontmatter by hand, you can add this to your
project's `AGENTS.md` or `CLAUDE.md`:

```markdown
Tasks live in `.foredeck/work/*.md`. Keep their frontmatter valid. Change a
task's status with `work_set_status` and record progress with `work_comment`
instead of editing the file. Do not edit task frontmatter inside a worktree.
```

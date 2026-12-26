# Settings and project overrides

T3 Code separates **device preferences** (saved locally per browser/device, like Appearance and Confirmations) from **server settings** (stored on each environment, like Threads, Worktrees, and Source control).

## Scope and inheritance

Use the **"Applying settings for …"** selector at the top of Settings (web/desktop) or the header filter (mobile) to choose which **environment(s)** and **project** you are editing:

- **All environments**: Bulk-edits every currently connected environment (offline environments keep their values). Controls show **Mixed** where environments disagree. A model is saved only on the environments that have it.
- **Project scope**: Creates a project override for that setting without changing environment defaults. Settings that cannot be overridden appear read-only.
- **Inheritance order**: `Project override` → `Environment setting` → `t3.json` in the repo → `Built-in default`. Leave a setting on **Inherit** to defer to the next tier.
- Click the **layers icon** beside a server setting to inspect its inheritance chain, jump to overriding projects, or **Reset all** back to the environment default.
- Where environments disagree, the same menu groups them by value. **Apply to all** copies a group's value to every other connected environment.
- **Per-project providers**: With a project selected in **Settings → Providers**, toggling a provider enables or disables it for that project only (in either direction). Running turns finish; no new turns start on a disabled provider. Work, Factory, and the assistant follow it too: their model choices for the project leave the provider out, a default or calling agent's model on it is skipped, and a Factory role or assistant assignment set to it is refused with a message naming the provider.

## One project's settings

Pick a project in **Settings → Projects** to open its settings on web or desktop. They are split into tabs: **General**, **Threads**, **Git**, **Review**, **Work** and **Factory**. **Work** and **Factory** show only when an environment holding the project offers them. Hover over or click the info icon beside a setting to read what it does. Whatever you change here applies to this project only.

## Pin and archive projects

- **Pin**: Pinned projects sort first in project pickers, the command palette, the sidebar filter, and mobile (`mod+shift+p` on a highlighted row, or **Settings → Projects**).
- **Archive**: Archive finished projects in **Settings → Projects** (mobile: **Settings → Projects → Organize**). Archived projects leave pickers while keeping their threads, settings, and files; unarchive anytime from Settings.
- Pinning or archiving a project that exists on multiple machines requires all of those machines to be connected.

## Project icons and multi-repo projects

- **Icons**: In **Settings → Projects**, set an icon, emoji, monogram, or image (applies across checkouts). Without one, T3 Code generates a two-character monogram (or single CJK character) from the project name.
- **Multiple repositories**: See [Projects with several repositories](./multi-repo-projects.md).

## Multiple repositories in one project

Open the project's settings and use **General → Repositories** to add existing Git checkout paths
and display names. On mobile, this is in **Settings → Projects & threads → Overview**.
Paths belong to the selected environment: use server paths when connected remotely.
Repositories can live in unrelated folders, but all must be on that environment.
The first repository retains the project's default working directory. Additional entries
can be reordered or removed; removing an association never deletes files.

Each repository must be independent. Duplicate paths, aliases, overlapping folders,
submodules, and two checkouts of the same repository are rejected. A monorepo containing
several apps remains one repository and keeps its original working folder, permissions, and normal worktree behavior. Saving only one repository does not enable multi-repository mode. A checkout already used as another project’s workspace cannot be added here.

Start a new conversation to use a changed repository list. Existing conversations retain
their original repositories and names, including after restart. Removing an association
does not remove an old conversation's access. A missing checkout stays part of that
conversation; restore it at its original path before continuing execution.

Multi-repository conversations use shared existing checkouts. Worktrees, worktree handoffs,
worktree-isolated delegation, and whole-turn undo are unavailable. Existing worktree threads
must be removed from the project's thread records before it can enter multi-repository mode;
archiving them does not suffice. Keep any history you need in its current project and create
a separate project for multi-repository work. No worktree is deleted by changing membership.
Scheduled tasks must use **Project checkout**; an existing task's incompatible workspace
choice must be changed explicitly.

The provider and runtime must support additional repository roots. The composer explains
unsupported choices before sending. Supported local integrations are Codex, Claude, OpenCode,
and Muse; OpenCode connected to an external server is unsupported. Update both server and
clients before using multi-repository projects.

## Work sources

Open the **Work** tab of the project's settings and use **Work sources** to add where the project's
[Work](./work.md) items come from. **Test** checks a source without changing it,
**Disconnect** hides it and keeps its thread links, and **Restore** brings it back.
Adding a source for the same folder or repository again restores the disconnected
one instead of creating a second.

## Factory

Open the project's settings and use **Factory** to set the verify command a
[Factory](./factory.md) delivery checks its work with, the optional setup command, the
author and reviewer models, the fix and review round limits, the verify timeout, blocking review
severities and high-risk effort. Setup runs in the prepared delivery worktree before the first
author turn of a single item or each child of a parent; a failure blocks before that turn and
**Resume** retries it. A project needs a verify command, or its own `verify`, `check` or `test`
script, and a model for its author before its items can be delivered; **Start** on a Work item asks for whichever is missing, so a first delivery
does not need this page.
Commands are an executable and its arguments, not a shell line. Each environment keeps its own
Factory settings for its checkout of the project.

## SonarQube

Open the project's settings and use **SonarQube** to connect the project to its analysis: the
server URL, the project key (left empty, it is read from `sonar.projectKey` in
`sonar-project.properties`), the organization for SonarQube Cloud, and a token. The token stays
on the environment and is stored once per server, so other projects on the same server need
none; it needs Browse, and Administer Issues to accept or dismiss issues. **Test connection**
checks all of this without saving. The server must use https.

**Quality gate blocks delivery** is on by default: a failed gate is a failing check, which
[Factory](./factory.md) and threads watching the pull request act on, and a pull request not yet
analysed keeps its checks pending. Turn it off to see the gate without anything waiting on it.
See [SonarQube on pull requests](./source-control.md#sonarqube-on-pull-requests).

## Worktree settings

Configure worktrees in **Settings → Worktrees** (environment default or project override):

- **Projects inside another repository**: A project folder that sits inside a repository without being committed to it can't start a worktree; T3 Code names that repository's root instead of checking out the whole parent tree. Add the repository root as the project, or run `git init` in the folder and create an initial commit.

- **Branch naming**: Choose a static prefix (default `t3/`), model-selected semantic prefix (`feat/`, `fix/`), or custom instructions. With a static prefix, a thread or task that already has a title gets its branch name from that title. Falls back to the temporary branch name if generation fails or collides.
- **Submodules** (under Advanced): Defaults to recursive checkout; set to **Top level only** or **Skip** (or `"worktreeSubmodules"` in `t3.json`) for repos with heavy nested submodules.
- **Sparse checkout**: Set `"worktreeSparsePatternsPath"` in `t3.json` to a repo-relative file of Git sparse-checkout patterns (non-cone syntax; requires Git 2.35+; enables `extensions.worktreeConfig`). Set Submodules to **Skip** if you don't want submodules initialized under excluded paths.
- **Worktree location** (per machine): Set an absolute path (e.g. `D:\worktrees` or `~/worktrees`) to store new worktrees elsewhere. Existing worktrees stay where they are; cleanup covers both folders.
- **Fast worktree checkout (beta)**: Enable **Settings → Labs → Fast worktree checkout** to start new threads sooner. On Windows and Linux, the worktree is prepared while you type the first message, and deleted after five minutes if you don’t send. On a Mac (Git 2.42+), new worktrees are cloned via APFS copy-on-write from a local cache, except for cross-drive paths, sparse checkouts, or Git LFS/filter repos.

### Storage cleanup

Enable automatic cleanup in **Settings → Worktrees → Cleanup** (off by default; runs on startup, on change, and hourly). Projects can set **Automatic worktree cleanup** to **Inherit**, **Off**, or **Custom**.

- **Triggers**: Inactive days, days after settlement (`0` = next cleanup), merged PRs (including GitHub squash/rebase merges into the default branch), or settled/archived threads with no commits beyond the default branch.
- **Safety**: Active sessions and shared worktrees are never removed. **Keep worktrees with local changes** defaults to **Uncommitted changes** (protects tracked edits and untracked files; removes ignored files like `.env`/build output). Choose **Any local files** (also protects ignored files except `node_modules`) or **Edited tracked files** (protects tracked edits only).
- **Kept worktrees**: When a worktree is due but stays for its local changes, cleanup still deletes what can be reinstalled or rebuilt: Git-ignored `node_modules` folders, and Git-ignored folders that the tool that made them tagged as a cache with `CACHEDIR.TAG` (such as Cargo's `target`). Every other file stays, including `.env`. With **Any local files**, only `node_modules` goes. An ignore rule must name the folder itself: a rule for its contents, such as `node_modules/*`, does not count. Folders that contain a Git repository stay, and so do installs that would free under 50 MB, such as pnpm packages that share disk space with the pnpm store. The thread shows a notice. Your setup script does not run again, so reinstall before you continue.
- **Delete with deleted threads**: Enable **Delete worktrees with deleted threads** to automatically clean up safe worktrees once their last thread is deleted.
- **Scratch folders**: Inactive and settled rules also apply to [no-project scratch folders](./thread-sidebar.md#start-without-a-project) (skipped if they contain a Git repo or enabled scheduled task). Because scratch files aren't in Git, deleted files cannot be recovered.
- **Manual run**: Click **Delete now** in **Settings → Maintenance → Cleanup** to run rules immediately and inspect what was removed, kept, or orphaned (untracked folders are listed but never auto-deleted).
- **Captures and logs**: Browser captures and rotated logs have separate machine-wide retention periods.

### Branches and worktrees

Choose a project at the top of **Settings → Worktrees** to see its branches, here and on each
remote, and its worktrees: how far each is ahead and behind, whether it is merged, and which
thread, delivery, worktree or pull request uses it. **Fetch and prune** reads the remote again.

- **Clean up merged…** lists everything merged that nothing uses. Nothing goes until you confirm,
  and you can leave rows out. Unmerged branches that cancelled deliveries left are listed
  separately, unchecked.
- **Delete** on a row deletes that one, after telling you what it may lose.
- **Restore** brings a deleted branch back at the same commit, until you reload the app.

The default branch, **Protected branches** (`main`, `master` and `release/*` unless you change
them), branches checked out in a worktree or with an open pull request, and worktrees with
uncommitted changes cannot be deleted here. Foredeck deletes branches only on the project's own
remote, never on `upstream`. A branch that was squash-merged outside Factory counts as not merged.
In a [project with several repositories](./multi-repo-projects.md), every repository it tracks is
listed, and each branch shows the repository it is in. Your own checkouts of them are never
switched or cleaned. The mobile app has Factory's cleanup settings but not this list.

## Keep the default branch current

Enable **Settings → Source control → Automatically pull** to fast-forward clean default-branch checkouts from their configured upstream. Skips checkouts with local changes, untracked files, local commits, other branches, or no upstream.

## Scheduled tasks and webhooks

Create and manage scheduled tasks in **Settings → Scheduled tasks** (web, desktop, and mobile).

- **Schedules**: Recurring fixed-time schedules use the target environment's time zone. **Once** uses your local time zone (runs on reconnect if offline).
- **Destination**: Choose **New thread each run**, **One thread (continue conversation)**, or **One thread (fresh session each run)**. Deleting a target thread deletes tasks bound to it; archiving a target thread causes runs to fail (settle it instead).
- **Stacked runs**: With **New thread each run**, the thread list shows a task's runs as one row, its newest run, with a count you open to reach the older runs. A run that needs you (an approval, a question, or a failure you have not settled) keeps its own row. Settling or snoozing the row moves the older runs with it.
- **Delivery** applies when runs continue a conversation in one thread. **Queue** waits for the current turn to finish. This is the default. Choose **Steer or start** to reach an agent that stays in one long turn. It sends the prompt to the active turn if the agent can accept it without interrupting work. It queues the prompt during approvals, questions, compaction, or a queue pause. Both modes start a turn if the thread is idle. Web and desktop show **Queued** while the prompt waits.
- **Quiet runs**: A successful run with no reply (for example, a check that found nothing) moves its thread to Settled without a completion alert, even if the thread was active. The thread stays if, for example, it is pinned, snoozed, has auto-settle turned off for that thread, watches a pull request, or waits on you or on work. If that changes later, the earlier check does not settle it. A thread that stays keeps an earlier result you have not opened marked **Done**. A reply, a failure, or a question works as usual.
- **Controls**: Edit, pause, resume, run now (except webhook tasks), or delete from the list.

### Webhook automations

Choose **On webhook** as a task's schedule to trigger runs from external services (e.g., GitHub PR or CI events). The sender must be able to reach the host's own address (for example over Tailscale or a LAN). Click **Rotate** to invalidate and replace the URL.

- **Prompt placeholders**: Insert `{{body.path}}`, `{{headers.name}}`, `{{query.name}}`, `{{body}}`, or `{{request}}`. Missing values render empty.
- **Untrusted input protection**: Placeholder values are wrapped in `<webhook-data-…>` tags, and `$`/`@`/leading `/` tokens are neutralized so untrusted payloads can't invoke skills or commands.
- **Signatures** (web/desktop setup): Enable **Require signature** to verify HMAC signatures (for GitHub, keep `x-hub-signature-256`, hex, and `sha256=` prefix with the same secret and `application/json`).
- **Filters**: Add conditions (using paths without braces, e.g. `headers.x-github-event` equals `pull_request`, or `body.action` is one of `opened, reopened`). All filters must match; non-matching requests are logged as **Filtered**.
- **Deduplication & coalescing**: Set a **Duplicate request key** (e.g. `{{headers.delivery-id}}`; ignores repeats for 7 days) or a **Coalesce key** with a 10–3600s window (default 120s; runs once with the latest payload when the window closes). Coalesced updates are rate-limited to 60/min (`HTTP 429`).
- **Debugging**: Open **Deliveries** from a task's menu (web/desktop) to inspect recent payloads and rendered prompts.

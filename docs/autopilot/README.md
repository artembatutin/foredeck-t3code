# Foredeck autopilot

The autopilot is Foredeck improving itself: agents pick up small Work items about Foredeck, write
the change, verify it, review it, open a pull request and, when the project allows it, merge it.
You write or approve the items and decide how much each step waits for you.

It is not a separate product. It is existing features wired together:

| Piece                                   | What it does here                                                                 | Where it is                                 |
| --------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------- |
| [Work](../user/work.md) Markdown source | Holds the backlog as one Markdown file per item                                   | `.foredeck/work/` in the project checkout   |
| [Factory](../user/factory.md)           | Delivers one item: author → verify → reviewers → pull request → merge → close-out | Project settings → **Factory**              |
| Factory **Start queued items**          | Starts the next Ready `autopilot` item as soon as one can start                   | Factory → Pipeline → **Start queued items** |

- [history.md](history.md): what each batch taught us, and the traps that still apply.
- [next.md](next.md): the proposed next loop, with an independent rater and the project assistant.

## How one item flows

```
.foredeck/work/fd-xxxxxx-slug.md   status: todo, labels: autopilot
        │  Start queued items on Automatic: Factory starts the next one as soon as one can start
        ▼
Factory delivery (up to Deliveries at once)
  author thread ── commits on feature/fd-xxxxxx-… in its own worktree
  verify ───────── the project's verify command, run by the server
  review ───────── built-in review + any custom reviewers, each on a fresh thread
  repair rounds ── failed verify or blocking findings go back to the author (limited)
  pull request ─── opened on the host with the criteria the review judged
  merge ────────── by Factory if Merge is set to Automatic, else by you
  close-out ────── item status → done when the host reports the merge
```

A delivery stops and waits for you (**Blocked**) when it runs out of repair or review rounds,
repeats the same failure, or the host refuses a merge. Its Factory section in Work says why and
offers **Resume** or **Cancel delivery**.

## How much you are involved

Every gate is a project setting or a step you choose to do yourself. From most to least involved:

| You decide                    | Setting or habit                                                        | Today on t3code                 |
| ----------------------------- | ----------------------------------------------------------------------- | ------------------------------- |
| Which items exist             | You write item files, or approve drafts by adding the `autopilot` label | You write or approve each item  |
| Which items run               | Only items labeled `autopilot` start by themselves                      | Label `autopilot`               |
| A parent's plan               | Factory → Pipeline → **Approve plan**: Owner or Automatic               | Owner                           |
| Whether a pull request merges | Factory → Pipeline → **Merge**: You or Automatic                        | Automatic                       |
| How hard reviews block        | **Blocking severities**, extra **reviewers**, **Limits**                | High; 2 fix and 2 review rounds |
| Whether the loop runs at all  | Factory → Pipeline → **Start queued items**, or a scheduled task        | Scheduled task every 10 minutes |

A delivery keeps the pipeline and limits it started with. Changing a setting affects only
deliveries started afterwards.

## Run a batch

1. **Write the items.** One file per item in `.foredeck/work/`, named `<id>-<slug>.md`, where the
   id is `fd-` plus six lowercase Crockford base-32 characters and the slug is the title in
   kebab case cut to 60 characters:

   ```markdown
   ---
   id: fd-hxz4yh
   title: Factory threads get the item's current description when it changed after they started
   status: todo
   labels: autopilot, batch-d
   created: "2026-11-30T23:40:00.000Z"
   updated: "2026-11-30T23:40:00.000Z"
   ---

   What broke and where it was seen. The behavior wanted, observable and testable.
   Which files or existing helpers to reuse. How to prove it (usually a unit test).
   ```

   Keep each item one reviewable change. Say how to prove it, and say what not to require: this
   environment has no API key for model evals, so an item that touches prompts says an eval is
   not required, or reviewers will block on it.

2. **Check the project.** Factory needs a verify command and an author model, and the repository
   needs a remote. For t3code the verify command is `vp run check:changed`.
3. **Let Factory pick them up.** Set **Start queued items** to **Automatic** in the project's Factory
   Pipeline. Factory then starts the next Ready `autopilot` item, highest priority first, then
   oldest, as soon as one can start: after a delivery ends or blocks, after the main check that follows a
   merge passes, after a Work change, and at server start, up to **Deliveries at once**. No agent
   turn or thread is spent on it, and nothing waits between runs (see
   [Deliver automatically](../user/factory.md#deliver-automatically)).

   A scheduled task is the alternative, for another label or extra steps before each start. It
   starts at most one delivery per run. The task used here before the setting existed:

   > First bring the project checkout up to date: run `git fetch origin` and
   > `git merge --ff-only origin/main` while main is checked out. If it does not fast-forward, start
   > nothing and say why. Then call factory_deliver with next: true, this project's id and the label
   > `autopilot`, and reply in one line with what it started, or why it started nothing. Never
   > resume, retry, cancel, merge or change settings.

   The agent only starts and reports. Unblocking is yours, on purpose: a blocked delivery usually
   means the item or Factory needs fixing, not another attempt. The queue goes on meanwhile: a
   blocked delivery holds no place in **Deliveries at once**, so the next item starts. Factory
   pauses the loop by itself when deliveries share a block (see
   [When the loop goes quiet](#when-the-loop-goes-quiet)).

4. **Watch.** Work → the item's Factory section shows the stage, the threads, the rounds and why it
   blocked.
5. **Unblock.** Read the blocking review or verify log first.
   - The author can fix it with another round: **Resume**.
   - The item asked for the wrong thing: edit the item, then **Cancel delivery** and
     **Deliver again**. Resume alone keeps the old text (see [history.md](history.md#traps)).
   - Factory itself misbehaved: fix Factory first, reinstall, then resume or deliver again.
6. **Ship Factory changes to the running app.** Merged changes reach the running Factory only
   after a reinstall from `main`: quit Foredeck, then run
   `zsh scripts/fd/install-desktop.sh` (see
   [Everyday desktop install](../operations/foredeck-development.md#everyday-desktop-install)).
   Running deliveries keep the old code until then.

## When the loop goes quiet

A start that finds no Ready item starts nothing; that is the normal idle state, not a failure.
With **Start queued items** on **Automatic**, adding or labeling an item starts it. With a scheduled task, each
run says so; add items, or pause the schedule. With **New thread each run** every idle run still leaves
a thread behind; a one-thread destination with a fresh session per run avoids that.

One blocked delivery does not quiet the loop, since it does not count against **Deliveries at
once**. When two or more deliveries are blocked for the same reason at the same stage, Factory
pauses the loop, so one repeating fault costs two deliveries at most: `factory_deliver` with `next`
starts nothing and answers `paused` with the reason, stage and blocked items. Fix that cause, then
resume or cancel one of them; the next start picks up again. Deliveries started by hand from Work
are not paused.

With a **Main check** set in the project's Factory settings, Factory runs it on the base branch
after each merge; a check that fails runs once more on the same commit, and only a second failure
counts. A check after a merge does not run again on a commit that has already passed, while
**Check main now** always runs. While the last one failed, `factory_deliver` with `next` starts nothing and
answers `paused` with reason `main_check_failed`, the commit and the log path. Fix main, then use
**Check main now** in the Factory settings; the loop resumes once a main check passes. Hand-started
deliveries are not held.

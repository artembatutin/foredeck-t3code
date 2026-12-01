# Foredeck autopilot

The autopilot is Foredeck improving itself: agents pick up small Work items about Foredeck, write
the change, verify it, review it, open a pull request and, when the project allows it, merge it.
You write or approve the items and decide how much each step waits for you.

It is not a separate product. It is three existing features wired together:

| Piece                                                                   | What it does here                                                                 | Where it is                               |
| ----------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ----------------------------------------- |
| [Work](../user/work.md) Markdown source                                 | Holds the backlog as one Markdown file per item                                   | `.foredeck/work/` in the project checkout |
| [Factory](../user/factory.md)                                           | Delivers one item: author → verify → reviewers → pull request → merge → close-out | Project settings → **Factory**            |
| [Scheduled task](../user/project-settings.md#scheduled-tasks-on-mobile) | Asks Factory every 10 minutes to start the next Ready item                        | Settings → **Scheduled tasks**            |

- [history.md](history.md): what each batch taught us, and the traps that still apply.
- [next.md](next.md): the proposed next loop, with an independent rater and the project assistant.

## How one item flows

```
.foredeck/work/fd-xxxxxx-slug.md   status: todo, labels: autopilot
        │  scheduled task: factory_deliver { next: true, label: autopilot }
        ▼
Factory delivery (one at a time per run)
  author thread ── commits on feature/fd-xxxxxx-… in its own worktree
  verify ───────── the project's verify command, run by the server
  review ───────── built-in review + any custom reviewers, each on a fresh thread
  repair rounds ── failed verify or blocking findings go back to the author (limited)
  pull request ─── opened on the host with the criteria the review judged
  merge ────────── by Factory if Merge automatically is on, else by you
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
| Which items run               | Only items with the label in the schedule prompt run                    | Label `autopilot`               |
| A parent's plan               | Factory → Pipeline → **Approve plan**: Owner or Automatic               | Owner                           |
| Whether a pull request merges | Factory → Pipeline → **Merge automatically**                            | On                              |
| How hard reviews block        | **Blocking severities**, extra **reviewers**, **Limits**                | High; 2 fix and 2 review rounds |
| Whether the loop runs at all  | Pause or resume the scheduled task                                      | Every 10 minutes                |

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
3. **Let the schedule pick them up.** The scheduled task starts at most one delivery per run, in
   source order. The task used here:

   > Call factory_deliver with next: true, this project's id and the label `autopilot`. Then call
   > factory_status for each `autopilot` item, and update its row in
   > `/Users/artembatutin/Documents/foredeck/factory-run/ledger.md`. Never resume, retry, cancel,
   > merge or change settings. If two deliveries are blocked for the same reason, start your reply
   > with "PAUSE RECOMMENDED: <reason>". Reply in 3 lines or fewer.

   The agent only starts and reports. Unblocking is yours, on purpose: a blocked delivery usually
   means the item or Factory needs fixing, not another attempt.

4. **Watch.** Work → the item's Factory section shows the stage, the threads and why it blocked.
   The ledger keeps one row per item with rounds, blocked reasons and the criteria as reviewed.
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

A run that finds no Ready item starts nothing and says so; that is the normal idle state, not a
failure. Add items, or pause the schedule. With **New thread each run** every idle run still leaves
a thread behind; a one-thread destination with a fresh session per run avoids that.

When two or more deliveries are blocked for the same reason at the same stage, Factory pauses the
loop: `factory_deliver` with `next` starts nothing and answers `paused` with the reason, stage and
blocked items. Fix that cause, then resume or cancel one of them; the next run picks up again.
Deliveries started by hand from Work are not paused.

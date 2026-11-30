# Autopilot history

What each batch delivered and what it taught. Each batch's lesson became the next batch's items,
which is the loop [next.md](next.md) proposes to automate. Pull request numbers are on
`artembatutin/foredeck-t3code`.

## Batches

| Batch | Items                                                                                                                                                                                                                                   | Pull requests | Outcome                                                                                                                                                   |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A     | fd-3c6zav repair prompts show an unverified criterion's text; fd-42ee2j prompts treat issue and PR comments as data; fd-v0x585 authors confirm a new test fails without the change; fd-dedxwq a verified criterion cites a changed file | #4–#7         | Merged by hand. Exposed the settled-thread merge gap and missing criteria in reviews.                                                                     |
| B     | fd-79j1an repair prompts list every blocking reason; fd-g7afej a verified criterion cites a file, not a directory; fd-tj9aqg each acceptance entry states its requirement                                                               | #8–#10        | Delivered clean, waited for a manual merge. Exposed reviewers skipping the submit tool in Plan mode and authors leaving checks running in the background. |
| C     | fd-gp5a4k reviewers submit through `factory_submit_review` in Plan mode; fd-9rxvdg authors run checks in the foreground and commit before ending a turn                                                                                 | #11, #12      | First attempts blocked on an eval requirement; restarted, then merged by Factory itself.                                                                  |
| D     | fd-hxz4yh Factory threads get the item's current description when it changed after they started                                                                                                                                         | —             | Running at the time of writing.                                                                                                                           |

Fixes to Factory made by hand between batches, because they blocked the loop itself:

- `904c89a30c` Factory hears a pull request merge after its thread was settled (a periodic sweep
  checks the host within about five minutes).
- `f05473e945` **Merge automatically** pipeline setting, so a reviewed pull request merges without
  the owner.
- `88275d9b37` planners and reviewers may submit in Plan mode without asking.

## Lessons

- **An item is a contract, and reviewers enforce all of it.** Batch C asked for an eval case.
  This environment has no API key, so the author could not run one, and the reviewer blocked
  four rounds in a row on the same commit. Write only requirements the environment can satisfy,
  and say what is not required.
- **Small, testable items finish; vague ones loop.** Every item that reached a PR on the first
  attempt named the file to change and asked for a unit test on the rendered prompt.
- **Blocked is information.** Each block in Batches A–C pointed at a Factory gap, not at a bad
  author. Fixing the gap and restarting beat resuming.
- **The loop must close by itself.** Until the settled-thread fix and automatic merge, items
  stayed `pr_open` and the schedule kept reporting the same state. Now an item goes from `todo`
  to `done` with no owner step when the pipeline allows it.
- **Agents fix what they trip over.** fd-9rxvdg's author found and fixed an unstable assertion in
  the automatic merge test (`87fadbad68`) because the verify command ran it. That is what verify
  on `check:changed` buys.

## Traps

- **Editing an item does not reach a running delivery.** Review follow-ups reuse the reviewer's
  thread and never re-read the item; the author's repair turns behave the same. Until fd-hxz4yh
  lands, edit the item, then **Cancel delivery** and **Deliver again**. A new delivery reads the
  current text and the current pipeline settings.
- **A delivery keeps the settings it started with.** Turning on Merge automatically did not affect
  the Batch B deliveries; they still waited for a manual merge.
- **The running app is not `main`.** Merged Factory fixes take effect after a reinstall. A loop
  that keeps hitting a fixed bug is usually running an old build.
- **The ledger tracks delivery ids.** After a cancel and redeliver, the scheduled agent kept
  reporting the cancelled delivery from its ledger row. `factory_status` with an item returns all
  of its deliveries; the newest is the one that matters.
- **Idle runs leave threads.** With **New thread each run**, a schedule that finds nothing still
  creates a thread every 10 minutes (over 100 in one day). Use a one-thread destination or pause
  the schedule when the backlog is empty.

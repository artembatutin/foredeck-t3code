# Next: a self-directing loop

Today the owner finds the problems and writes the items; the autopilot only delivers them. The
next step is to have the system propose its own work, while the owner keeps a dial for how much
of it needs approval:

```
          ┌──────────────── evidence ◄────────────────┐
          ▼                                           │
   Independent rater ── proposals ──► Project assistant ── Work items ──► Factory
   (reads, scores,                    (briefs, priority,   (intake gate)   (author, verify,
    never builds)                      capture)                             reviewers, PR, merge)
```

## Design choices

**The swarm already exists; do not build a second one.** Factory is the team: a planner splits a
parent, an author writes, the server verifies, up to five named reviewers check, and repair rounds
loop between them. The project assistant is the manager: it keeps a ranked portfolio of briefs,
captures them as Work items and hands them to Factory (`assistant_assign` with the `factory`
executor). New work belongs in those two, not in a parallel orchestrator.

**The rater is independent of everyone it judges.**

- It never writes product code, never approves its own proposals and never grades work it
  proposed in the same run.
- It runs in a fresh session each time, read-only, ideally on a different model from the author's.
- It rates two things:
  - What to work on next.
  - How the last batch went: blocked reasons, repair rounds, owner touches, review findings that
    repeat.
- It reads evidence rather than guessing:
  - Factory delivery records (`factory_status`) and review evidence under the T3 home.
  - Verify logs and merged pull requests.
  - Item notes and its own earlier notes (`rater.md`).
  - Open issues, and the non-negotiables in `AGENTS.md` (performance, every surface, remote).
- Each proposal carries the evidence it came from and a score on a fixed rubric:

| Criterion     | Question                                                           |
| ------------- | ------------------------------------------------------------------ |
| Autonomy gain | Does it remove a block or an owner step the loop hit?              |
| Frequency     | How many deliveries or runs showed it?                             |
| Size          | Is it one reviewable change with a unit-testable outcome?          |
| Confidence    | Is the cause shown in code or records, not inferred?               |
| Risk          | Does it touch persistence, auth, contracts or Factory's own gates? |

**The owner's involvement is a setting, not a mood.** One new gate covers intake. The existing
plan and merge gates stay as they are:

| Preset     | Intake (new)                 | Approve plan | Merge     | Fits                                           |
| ---------- | ---------------------------- | ------------ | --------- | ---------------------------------------------- |
| Supervised | Owner approves each proposal | Owner        | Owner     | New projects, risky areas                      |
| Trusted    | Owner approves each proposal | Automatic    | Automatic | Today's t3code                                 |
| Autonomous | Automatic, within caps       | Automatic    | Automatic | Well-tested areas with a strong verify command |

Caps that apply under any preset:

- At most N deliveries at once, blocked ones not counted.
- At most M new items a day.
- A pause when two deliveries block for the same reason at the same stage. `factory_deliver` with
  `next` enforces it today.

**Self-modification always asks.** Even under Autonomous, a proposal that changes Factory's own
safety needs the owner:

- verify, review validation, approval checks, permissions or runtime modes;
- the autopilot's settings or caps;
- the rater's rubric.

The system may improve how it works, not loosen how it is checked.

## Phases

1. **Rater as a scheduled task (no code).**
   - Add a daily scheduled task "Autopilot rater" with a one-thread, fresh-session destination.
   - It reads the evidence above and writes at most three proposals as item files with
     `status: todo` and the label `proposed`, not `autopilot`. You approve a proposal by relabeling
     it.
   - Switch the delivery schedule to a one-thread destination so idle runs stop adding threads.
   - Track in `rater.md` how many proposals you accept and how many of them merge without a block.
     This tells us whether the rater is worth trusting before it gets any authority.
2. **Route proposals through the assistant (small code).**
   - Proposals become assistant briefs with a priority rank, so the portfolio, not file order,
     decides what runs next.
   - Today the assistant needs the owner for every authorization, and it cannot call
     `factory_deliver` or schedule tasks. Phase 2 adds the intake setting: under Automatic, a brief
     that came from the rater and passes the caps is authorized without the owner.
   - A scheduled task can post into the assistant's thread: bind it to that thread in `continue`
     mode, and its prompt arrives as a message carrying the task's id. The server reads that id
     from the running turn, so a brief the turn creates is the rater's, and that turn can never
     authorize. No new channel is needed.
3. **Presets and caps in Factory settings.**
   - The three presets set the intake, plan and merge gates together.
   - Caps are enforced by the server, not by a prompt.
   - Batch results stay in Work and `rater.md`, with no new dashboard.

## Decisions for the owner

- The rater's model and cadence, and whether it may read open GitHub issues.
- The caps: open deliveries, items per day, proposals per run.
- Which areas the rater may propose in at first. A starting set: Factory, Work and the assistant.
- Whether Phase 2 waits until a target acceptance rate is reached in Phase 1.

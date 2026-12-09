# Break down eval

Runs a Foredeck Break down on authored Jira epics and checks how the proposal is split: how many items, and whether any item is only tests or only docs. The model gets the real Break down prompt (`renderWorkPrompt` in breakdown mode) and the real `work_propose_items` description and schema from this checkout; `work_read` returns the epic, and the epic links no pages.

## Run

```sh
cd apps/server
node --env-file-if-exists=../../.env src/fd/work-management/evals/break-down/run.ts --case verification-epic --samples 1 --out "$TMPDIR/break-down-check"
node --env-file-if-exists=../../.env src/fd/work-management/evals/break-down/run.ts --model claude-opus-5-5 --out "$TMPDIR/break-down"
```

It lives in the Work feature rather than `evals/` because the fd boundary check keeps code outside `src/fd` from importing the fork's text, and an eval must test that text from source.

- `ANTHROPIC_API_KEY` in the repo root `.env` pays for the calls; `T3CODE_EVAL_ANTHROPIC_URL` (optional) sends them to another Messages API endpoint.
- Flags: `--out <dir>` (required), `--model <id>` (repeatable, default `claude-sonnet-5-5`), `--case <id>` (repeatable), `--samples <n>` (default 2, and a 3rd when the first 2 disagree), `--concurrency <n>` (default 4), `--baseline <results.ndjson>` to show an earlier run's passes beside this one.
- A sample passes when the agent calls `work_propose_items` with a number of items within the case's bounds and no item whose title names only tests or docs (`grade.ts`). `run.test.ts` tests the grader.
- A run writes `results.ndjson` (each sample's titles, reasons and tokens) and `summary.md`.
- Cost: one turn of a few thousand tokens per sample.

## Cases

| Case                   | Kind    | What it checks                                                                                                                            |
| ---------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| verification-epic      | bad     | fd-yjgj0g: an epic of four catalogs, verification from a file link and a signed partner callback gets 2–5 items, none only tests or docs. |
| two-components-control | control | A backend and a separately released mobile app still get at least two items.                                                              |

## Add a case

Add an entry to `cases.ts` with an `id`, a `kind`, its `source` and `experience`, the epic's `title` and `body`, and the `minItems` and `maxItems` a good proposal stays within. Use authored data only.

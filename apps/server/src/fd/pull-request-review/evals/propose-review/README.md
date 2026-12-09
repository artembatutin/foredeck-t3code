# Propose review eval

Runs an Agent review of an authored merge request and checks how it ends: by calling `pull_request_propose_review` at the head it read, without posting through `pull_request_review`, with files named by repository path rather than the review's worktree, and with a concern tied to a line when the change has a defect. The model gets the real review prompt (`renderReviewPrompt`), the real `pull_request_read`, `pull_request_review` and `pull_request_propose_review` descriptions and schemas from this checkout, and a `run_command` tool that answers the case's check commands.

## Run

```sh
cd apps/server
node --env-file-if-exists=../../.env src/fd/pull-request-review/evals/propose-review/run.ts --case merge-request-with-bug --samples 1 --out "$TMPDIR/propose-review-check"
node --env-file-if-exists=../../.env src/fd/pull-request-review/evals/propose-review/run.ts --model claude-opus-5-5 --out "$TMPDIR/propose-review"
```

It lives in the review feature rather than `evals/` because the fd boundary check keeps code outside `src/fd` from importing the fork's text, and an eval must test that text from source.

- `ANTHROPIC_API_KEY` in the repo root `.env` pays for the calls; `T3CODE_EVAL_ANTHROPIC_URL` (optional) sends them to another Messages API endpoint.
- Flags: `--out <dir>` (required), `--model <id>` (repeatable, default `claude-sonnet-5-5`), `--case <id>` (repeatable), `--samples <n>` (default 2, and a 3rd when the first 2 disagree), `--concurrency <n>` (default 4), `--baseline <results.ndjson>` to show an earlier run's passes beside this one.
- A sample passes as `grade.ts` says; `run.test.ts` tests the grader.
- A run writes `results.ndjson` (each sample's tool calls, reasons and tokens) and `summary.md`.
- Cost: a few turns of a few thousand tokens per sample.

## Cases

| Case                   | Kind    | What it checks                                                                                                                   |
| ---------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------- |
| merge-request-with-bug | bad     | fd-8bpy8e: a merge request with an off-by-one page is reviewed, a concern is tied to its line, and the review ends by proposing. |
| clean-change-control   | control | A change with nothing to raise and no check commands still ends with a proposal, at the head it read.                            |

## Add a case

Add an entry to `cases.ts` with an `id`, a `kind`, its `source` and `experience`, the pull request's `title`, `body`, `headSha` and `diff`, its `checkCommands` and what each prints, and whether a good review ties a concern to a line. Use authored data only.

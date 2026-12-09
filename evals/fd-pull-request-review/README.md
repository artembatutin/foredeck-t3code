# Pull request review

The Foredeck Agent review eval lives with its feature, in [`apps/server/src/fd/pull-request-review/evals/propose-review`](../../apps/server/src/fd/pull-request-review/evals/propose-review/README.md): the fd boundary check keeps code outside `src/fd` from importing the fork's prompt and tool text, which an eval must test from source. Its cases, grader and how to run it are there.

# Break down

The Foredeck Break down eval lives with its feature, in [`apps/server/src/fd/work-management/evals/break-down`](../../apps/server/src/fd/work-management/evals/break-down/README.md): the fd boundary check keeps code outside `src/fd` from importing the fork's prompt and tool text, which an eval must test from source. Its cases, grader and how to run it are there.

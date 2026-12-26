import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

/**
 * Lines a feature wants in the description of a pull request made from a thread, such as the
 * `Fixes <short ID>` Work adds for a Sentry issue. Git asks through this, so it imports no
 * feature and no feature's services; the default adds nothing.
 */
export class PullRequestLines extends Context.Reference<
  (threadId: ThreadId) => Effect.Effect<ReadonlyArray<string>>
>("t3/fd/pull-request-lines/PullRequestLines", {
  defaultValue: () => () => Effect.succeed([]),
}) {}

/** `body` with each line it does not carry yet, after a blank line. */
export const withPullRequestLines = (body: string, lines: ReadonlyArray<string>): string => {
  const present = new Set(body.split(/\r?\n/).map((line) => line.trim()));
  const missing = lines.filter((line) => !present.has(line));
  return missing.length === 0 ? body : `${body.trimEnd()}\n\n${missing.join("\n")}\n`;
};

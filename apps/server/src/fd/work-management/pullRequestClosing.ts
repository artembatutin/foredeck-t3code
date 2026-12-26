import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { workItemClosingLine } from "@t3tools/contracts/fd/work-management";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { PullRequestLines } from "../pull-request-lines/index.ts";
import * as WorkLinkStore from "./persistence/WorkLinkStore.ts";
import * as WorkSourceStore from "./persistence/WorkSourceStore.ts";

/**
 * The closing lines (see `workItemClosingLine`) of the items a thread was started on, for the
 * description of a pull request made from it. A link made by hand or by an agent adds none: only a
 * thread started on an item is that item's fix.
 */
const make = Effect.gen(function* () {
  const links = yield* WorkLinkStore.WorkLinkStore;
  const sources = yield* WorkSourceStore.WorkSourceStore;
  return (threadId: ThreadId) =>
    Effect.gen(function* () {
      const started = (yield* links.listByThread(threadId)).filter(
        (link) => link.source === "started",
      );
      const lines = yield* Effect.forEach(started, (link) =>
        sources
          .get(link.sourceId)
          .pipe(
            Effect.map((source) =>
              Option.isSome(source)
                ? workItemClosingLine({ kind: source.value.kind, key: link.snapshot.key })
                : null,
            ),
          ),
      );
      return lines.filter((line) => line !== null);
      // Best effort: a description without the line beats a pull request that was not opened.
    }).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
});

export const layer = Layer.effect(PullRequestLines, make);

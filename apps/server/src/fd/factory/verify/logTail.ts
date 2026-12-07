import * as NodeUtil from "node:util";

import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";

import { FactoryEvidenceError } from "./FactoryEvidence.ts";

/** How much of a failed verify log its fingerprint and the fix-verify prompt use. */
const TAIL_BYTES = 6 * 1024;

const decoder = new TextDecoder();

/**
 * The end of a verify log: its last 6 KiB, from the first full line when the log is longer,
 * and whether the log was cut. Only that much is read, however long the log grew.
 */
export const readLogTail = Effect.fn("FactoryEvidence.readLogTail")(function* (logPath: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  return yield* Effect.gen(function* () {
    const file = yield* fileSystem.open(logPath, { flag: "r" });
    const size = BigInt((yield* file.stat).size);
    const start = size > BigInt(TAIL_BYTES) ? size - BigInt(TAIL_BYTES) : 0n;
    const bytes = yield* file.readAlloc(Number(size - start), { position: start });
    const text = decoder.decode(Option.getOrElse(bytes, () => new Uint8Array()));
    // A cut log starts mid-line, maybe mid-character.
    const whole = start > 0n && text.includes("\n") ? text.slice(text.indexOf("\n") + 1) : text;
    return { text: whole.trimEnd(), cut: start > 0n };
  }).pipe(
    Effect.scoped,
    Effect.catchTags({
      PlatformError: (cause) =>
        Effect.fail(new FactoryEvidenceError({ operation: "read", path: logPath, cause })),
    }),
  );
});

/** How much of a blocking verify's log end a blocked delivery's card shows. */
const BLOCK_LOG_LINES = 20;
const BLOCK_LOG_CHARS = 4_000;

// npm ends a failure with where its own debug log is, on one line or with the path on the next.
const OWN_LOG_POINTER = /A complete log of this run can be found in:\s*$/;
const OWN_LOG_POINTER_WITH_PATH = /A complete log of this run can be found in:\s*\S/;

/** The lines without those that only point at a tool's own log file, unless nothing else is left. */
const withoutOwnLogPointers = (lines: ReadonlyArray<string>): ReadonlyArray<string> => {
  const kept = lines.filter(
    (line, index) =>
      !OWN_LOG_POINTER.test(line) &&
      !OWN_LOG_POINTER_WITH_PATH.test(line) &&
      !(index > 0 && OWN_LOG_POINTER.test(lines[index - 1] ?? "")),
  );
  return kept.some((line) => line.trim() !== "") ? kept : lines;
};

/**
 * A log end bounded for a client: terminal control sequences removed, lines that only point at a
 * tool's own log file dropped while others remain, then its last 20 lines and
 * at most 4,000 characters. `cut` says the log holds more than `text`. Undefined when nothing is
 * left to show.
 */
export const boundBlockLog = (tail: {
  readonly text: string;
  readonly cut: boolean;
}): { readonly text: string; readonly cut: boolean } | undefined => {
  const lines = withoutOwnLogPointers(
    NodeUtil.stripVTControlCharacters(tail.text).replace(/\r\n?/g, "\n").trimEnd().split("\n"),
  );
  const kept = lines.slice(-BLOCK_LOG_LINES).join("\n");
  const text = kept.length > BLOCK_LOG_CHARS ? kept.slice(-BLOCK_LOG_CHARS) : kept;
  if (text.trim() === "") return undefined;
  return { text, cut: tail.cut || lines.length > BLOCK_LOG_LINES || text.length < kept.length };
};

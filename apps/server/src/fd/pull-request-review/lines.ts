import { HUNK_HEADER, headerPath } from "../../pullRequest/pullRequestReviewGuideNormalize.ts";

/** A line of the new side of a file. */
export interface TrackedLine {
  readonly path: string;
  readonly line: number;
}

/**
 * Where `line` of `path` is after one commit's `patch`, or null when the commit changed or
 * removed that line. A file the commit does not touch keeps its line.
 */
export function lineAfterCommit(patch: string, tracked: TrackedLine): TrackedLine | null {
  let oldPath: string | null = null;
  let inFile = false;
  let inHunks = false;
  let newPath = tracked.path;
  let delta = 0;
  let oldLine = 0;
  let newLine = 0;
  let settled: TrackedLine | null | undefined;

  const finishFile = () => {
    if (inFile && settled === undefined) settled = { path: newPath, line: tracked.line + delta };
  };

  for (const text of patch.split("\n")) {
    if (settled !== undefined) break;
    if (text.startsWith("diff --git ")) {
      finishFile();
      oldPath = null;
      inFile = false;
      inHunks = false;
    } else if (!inHunks && text.startsWith("--- ")) {
      oldPath = headerPath(text, "a/");
    } else if (!inHunks && text.startsWith("+++ ")) {
      inFile = oldPath === tracked.path;
      if (inFile) {
        const next = headerPath(text, "b/");
        // The commit deleted the file.
        if (next === null) settled = null;
        else newPath = next;
      }
    } else if (text.startsWith("@@")) {
      const header = HUNK_HEADER.exec(text);
      if (header === null) continue;
      inHunks = true;
      if (!inFile) continue;
      const oldCount = header[2] === undefined ? 1 : Number(header[2]);
      const newCount = header[4] === undefined ? 1 : Number(header[4]);
      // An empty side's start names the line before the hunk.
      oldLine = Number(header[1]) + (oldCount === 0 ? 1 : 0);
      newLine = Number(header[3]) + (newCount === 0 ? 1 : 0);
      if (tracked.line < oldLine) settled = { path: newPath, line: tracked.line + delta };
    } else if (inFile && inHunks) {
      if (text.startsWith("+")) {
        newLine += 1;
      } else if (text.startsWith("-")) {
        if (oldLine === tracked.line) settled = null;
        oldLine += 1;
      } else if (text.startsWith(" ")) {
        if (oldLine === tracked.line) settled = { path: newPath, line: newLine };
        oldLine += 1;
        newLine += 1;
      } else {
        continue;
      }
      delta = newLine - oldLine;
    }
  }
  finishFile();
  return settled === undefined ? tracked : settled;
}

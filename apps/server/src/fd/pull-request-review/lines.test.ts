import { describe, expect, it } from "@effect/vitest";

import { lineAfterCommit } from "./lines.ts";

const patch = (path: string, ...hunks: ReadonlyArray<string>) =>
  [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`, ...hunks].join("\n");

const at = (line: number) => ({ path: "src/a.ts", line });

describe("lineAfterCommit", () => {
  it("keeps a line of a file the commit does not touch", () => {
    expect(lineAfterCommit(patch("src/b.ts", "@@ -1 +1 @@", "-x", "+y"), at(4))).toEqual(at(4));
  });

  it("shifts a line below added lines and keeps one above them", () => {
    const added = patch("src/a.ts", "@@ -2,0 +3,2 @@", "+new one", "+new two");
    expect(lineAfterCommit(added, at(2))).toEqual(at(2));
    expect(lineAfterCommit(added, at(3))).toEqual(at(5));
  });

  it("follows a context line inside a hunk", () => {
    const hunk = patch("src/a.ts", "@@ -1,3 +1,4 @@", " one", "+inserted", " two", " three");
    expect(lineAfterCommit(hunk, at(2))).toEqual(at(3));
  });

  it("reports a removed or replaced line as changed", () => {
    const replaced = patch("src/a.ts", "@@ -1,3 +1,3 @@", " one", "-two", "+TWO", " three");
    expect(lineAfterCommit(replaced, at(2))).toBeNull();
  });

  it("shifts a line below removed lines", () => {
    const removed = patch("src/a.ts", "@@ -2,2 +1,0 @@", "-two", "-three");
    expect(lineAfterCommit(removed, at(6))).toEqual(at(4));
  });

  it("follows a renamed file and reports a deleted one as changed", () => {
    const renamed = [
      "diff --git a/src/a.ts b/src/c.ts",
      "--- a/src/a.ts",
      "+++ b/src/c.ts",
      "@@ -1,1 +1,1 @@",
      "-x",
      "+y",
    ].join("\n");
    expect(lineAfterCommit(renamed, at(5))).toEqual({ path: "src/c.ts", line: 5 });
    const deleted = ["diff --git a/src/a.ts b/src/a.ts", "--- a/src/a.ts", "+++ /dev/null"].join(
      "\n",
    );
    expect(lineAfterCommit(deleted, at(1))).toBeNull();
  });
});

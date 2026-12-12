import { assert, describe, it } from "@effect/vitest";

import { namedPathCandidates, orderAvoidingOverlap, pathsOverlap } from "./overlap.ts";

describe("namedPathCandidates", () => {
  it("reads code spans and Markdown link targets, without anchors or line numbers", () => {
    assert.deepStrictEqual(
      namedPathCandidates(
        [
          "`startNext` in `apps/server/src/fd/factory/FactoryService.ts` (around 1740-1795)",
          "and `./git/changedPaths.ts:12`, `schemas.ts:281-300`, `docs/`.",
          'See [the runbook](docs/operations/dev.md#setup "Setup") and [here](<src/a.ts>).',
        ].join("\n"),
      ),
      [
        "startNext",
        "apps/server/src/fd/factory/FactoryService.ts",
        "git/changedPaths.ts",
        "schemas.ts",
        "docs",
        "docs/operations/dev.md",
        "src/a.ts",
      ],
    );
  });

  it("leaves out commands, URLs and paths outside the checkout", () => {
    assert.deepStrictEqual(
      namedPathCandidates(
        [
          "Run `vp run typecheck`, read [docs](https://example.com/a.ts) or `mailto:x`,",
          "never `/etc/hosts`, `../secret.ts`, `a//b.ts` or `C:\\x.ts`.",
        ].join("\n"),
      ),
      [],
    );
  });
});

describe("pathsOverlap", () => {
  it("matches the same file and a directory with a file under it, either way", () => {
    assert.isTrue(pathsOverlap(["a.ts"], ["b.ts", "a.ts"]));
    assert.isTrue(pathsOverlap(["src"], ["src/a.ts"]));
    assert.isTrue(pathsOverlap(["src/a.ts"], ["src"]));
    assert.isFalse(pathsOverlap(["src"], ["srcs/a.ts"]));
    assert.isFalse(pathsOverlap([], ["a.ts"]));
  });
});

describe("orderAvoidingOverlap", () => {
  it("moves overlapping items after the rest, each part in its order", () => {
    const { order, overlapping } = orderAvoidingOverlap(
      [
        { item: "first", paths: ["a.ts"] },
        { item: "second", paths: [] },
        { item: "third", paths: ["src/a"] },
        { item: "fourth", paths: ["b.ts"] },
      ],
      ["a.ts", "src/a/x.ts"],
    );
    assert.deepStrictEqual(order, ["second", "fourth", "first", "third"]);
    assert.deepStrictEqual(overlapping, ["first", "third"]);
  });
});

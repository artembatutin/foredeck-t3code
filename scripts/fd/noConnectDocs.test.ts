// @effect-diagnostics nodeBuiltinImport:off - Reads the checked-in user docs directly.
import { describe, expect, it } from "@effect/vitest";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const userDocs = NodePath.join(import.meta.dirname, "../../docs/user");
const statesAbsence = /Foredeck has no|no T3 Connect|has no effect/;

// fd-w89bsh: the server refuses T3 Connect, so a user doc may name it only to say it is absent.
describe("user docs", () => {
  it("mention T3 Connect only to say Foredeck has none", () => {
    const offending = NodeFS.readdirSync(userDocs, { recursive: true, encoding: "utf8" })
      .filter((file) => /\.(md|svg)$/.test(file))
      .flatMap((file) =>
        NodeFS.readFileSync(NodePath.join(userDocs, file), "utf8")
          .split("\n")
          .map((line, index) => ({ line, at: `${file}:${index + 1}` }))
          .filter(({ line }) => /T3 Connect/.test(line) && !statesAbsence.test(line))
          .map(({ at }) => at),
      );
    expect(offending).toEqual([]);
  });
});

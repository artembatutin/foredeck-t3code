// oxlint-disable effecttsgo/node-builtin-import -- Reads the checked-in user docs directly.
import { describe, expect, it } from "@effect/vitest";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const userDocs = NodePath.join(import.meta.dirname, "../../docs/user");

// Upstream docs describe T3 Connect, so an upstream update can bring it back.
describe("user docs", () => {
  it("never mention T3 Connect", () => {
    const offending = NodeFS.readdirSync(userDocs, { recursive: true, encoding: "utf8" })
      .filter((file) => /\.(md|svg)$/.test(file))
      .flatMap((file) =>
        NodeFS.readFileSync(NodePath.join(userDocs, file), "utf8")
          .split("\n")
          .flatMap((line, index) => (/T3 Connect/i.test(line) ? [`${file}:${index + 1}`] : [])),
      );
    expect(offending).toEqual([]);
  });
});

import { describe, expect, it } from "@effect/vitest";

import { factoryBranchCleanupLine } from "./branchCleanup.ts";

const sha = "0123456789abcdef0123456789abcdef01234567";

describe("factoryBranchCleanupLine", () => {
  it.each([
    [undefined, undefined],
    [{ local: "absent", remote: "absent" }, undefined],
    [
      { local: "deleted", remote: "deleted", sha },
      "Deleted here and on the remote. It ended at 0123456789.",
    ],
    [
      { local: "deleted", remote: "kept", sha, reason: "failed" },
      "Deleted here. It ended at 0123456789. Kept on the remote: it could not be deleted.",
    ],
    [
      { local: "kept", remote: "absent", reason: "unpushed" },
      "Kept here: has commits no remote has.",
    ],
    [{ local: "kept", remote: "absent", reason: "a later server's" }, "Kept here."],
  ] as const)("reads %o", (cleanup, line) => {
    expect(factoryBranchCleanupLine(cleanup)).toBe(line);
  });
});

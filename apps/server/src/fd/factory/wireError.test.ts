import { describe, expect, it } from "@effect/vitest";

import { FactoryRemoteMissingError } from "./git/remote.ts";
import { toFactoryError } from "./wireError.ts";

describe("toFactoryError", () => {
  it("reads a missing remote as a refusal before anything started", () => {
    const error = toFactoryError(new FactoryRemoteMissingError({ workspaceRoot: "/repo" }));

    expect(error.reason).toBe("refused");
    expect(error.message.startsWith("Nothing started:")).toBe(true);
    expect(error.message).toContain("Git remote");
    expect(error.message).toContain("pull request");
    expect(error.message).toContain("git remote add");
  });
});

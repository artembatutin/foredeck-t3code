import { describe, expect, it } from "vite-plus/test";

import { acpCommandOutputFields, acpUnnamedTextEndsInsideCode } from "./adapter.ts";

describe("acpUnnamedTextEndsInsideCode", () => {
  it("detects text ending inside an unclosed inline code span or code fence", () => {
    expect(
      acpUnnamedTextEndsInsideCode("Permissions (config `umask 027` app `0750` & keyring `0"),
    ).toBe(true);
    expect(acpUnnamedTextEndsInsideCode("Use ``git status`` and ``npm test")).toBe(true);
    expect(acpUnnamedTextEndsInsideCode("Look at `foo.")).toBe(true);
    expect(acpUnnamedTextEndsInsideCode("Here is the script:\n```bash\necho 'done.'\n")).toBe(true);
    expect(acpUnnamedTextEndsInsideCode("~~~\nls\n")).toBe(true);
  });

  it("treats closed code and plain text as safe to split", () => {
    expect(acpUnnamedTextEndsInsideCode("Let me check `config.json`.")).toBe(false);
    expect(acpUnnamedTextEndsInsideCode("Use \\`escaped\\` ticks.")).toBe(false);
    expect(acpUnnamedTextEndsInsideCode("Here is the script:\n```bash\necho ok\n```\n")).toBe(
      false,
    );
    expect(acpUnnamedTextEndsInsideCode("I'll search **/*.ts for usages.")).toBe(false);
    expect(acpUnnamedTextEndsInsideCode("Checking")).toBe(false);
    expect(acpUnnamedTextEndsInsideCode("")).toBe(false);
  });
});

describe("acpCommandOutputFields", () => {
  it("reads the exit code from a trailer ending the output and keeps the output", () => {
    const passed = "ok\n<shellId: 3 completed with exit code 0>\n";
    expect(acpCommandOutputFields("completed", { output: passed })).toEqual({
      output: passed,
      exitCode: 0,
    });
    const failed = "FAIL src/a.test.ts\n<shellId: 12 completed with exit code 2>";
    expect(acpCommandOutputFields("completed", { output: failed })).toEqual({
      output: failed,
      exitCode: 2,
    });
  });

  it("prefers a structured exit code over the trailer", () => {
    const output = "done\n<shellId: 1 completed with exit code 2>";
    expect(acpCommandOutputFields("completed", { output, exitCode: 0 })).toEqual({
      output,
      exitCode: 0,
    });
  });

  it("ignores a trailer that does not end the output", () => {
    const output = "<shellId: 1 completed with exit code 2>\nnext command ran";
    expect(acpCommandOutputFields("completed", { output })).toEqual({ output });
  });

  it("gives interrupted and running commands no exit code", () => {
    const output = "partial\n<shellId: 1 completed with exit code 2>";
    expect(acpCommandOutputFields("interrupted", { output })).toEqual({ output });
    expect(acpCommandOutputFields("running", { output })).toEqual({ output });
  });
});

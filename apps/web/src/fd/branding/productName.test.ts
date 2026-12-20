// @effect-diagnostics nodeBuiltinImport:off - a plain test that reads a few source files.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

const SRC = NodePath.resolve(import.meta.dirname, "../..");
const BOOT_ERROR = "lib/bootError.ts";

const FILES_THAT_NAME_THE_APP = [BOOT_ERROR];

const read = (file: string) => NodeFS.readFileSync(NodePath.join(SRC, file), "utf8");

describe("web app product name", () => {
  it.each(FILES_THAT_NAME_THE_APP)("%s names the app Foredeck, not T3 Code", (file) => {
    const source = read(file);
    expect(source).not.toContain("T3 Code");
    expect(source).toContain("FOREDECK_PRODUCT_NAME");
  });

  it("does not send a failed start to the upstream download page or repository", () => {
    const source = read(BOOT_ERROR);
    expect(source).not.toContain("t3.codes/download");
    expect(source).not.toContain("pingdotgg/t3code");
  });
});

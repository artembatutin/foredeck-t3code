import { describe, expect, it } from "@effect/vitest";

import { factoryCommandFromLine, factoryCommandLine } from "./commandLine.ts";
import type { FactoryCommandDraft } from "./settingsDraft.ts";

describe("factoryCommandFromLine", () => {
  const cases: ReadonlyArray<readonly [string, FactoryCommandDraft]> = [
    ["npm run test", { executable: "npm", args: ["run", "test"] }],
    ["  npm   run\t\ttest  ", { executable: "npm", args: ["run", "test"] }],
    [`sh -c "echo a  b"`, { executable: "sh", args: ["-c", "echo a  b"] }],
    [`sh -c 'say "hi"'`, { executable: "sh", args: ["-c", 'say "hi"'] }],
    [`x a"b c"'d'`, { executable: "x", args: ["ab cd"] }],
    [`x "" '' y`, { executable: "x", args: ["", "", "y"] }],
    [`x "a b`, { executable: "x", args: ["a b"] }],
    [`x 'it"s`, { executable: "x", args: ['it"s'] }],
    [`C:\\Tools\\run.exe C:\\work\\`, { executable: "C:\\Tools\\run.exe", args: ["C:\\work\\"] }],
    ["", { executable: "", args: [] }],
    [" \t ", { executable: "", args: [] }],
  ];
  it.each(cases)("reads %j", (line, draft) => {
    expect(factoryCommandFromLine(line)).toStrictEqual(draft);
  });
});

describe("factoryCommandLine", () => {
  it("writes plain words bare", () => {
    expect(factoryCommandLine({ executable: "npm", args: ["run", "test"] })).toBe("npm run test");
  });

  it("quotes only the words that need it", () => {
    expect(
      factoryCommandLine({ executable: "sh", args: ["-c", "a b", "", 'say "hi"', "it's"] }),
    ).toBe(`sh -c "a b" "" 'say "hi"' "it's"`);
  });

  it("writes an empty command as a blank line", () => {
    expect(factoryCommandLine({ executable: "", args: [] })).toBe("");
  });

  it("splits back to every draft it writes", () => {
    const drafts: ReadonlyArray<FactoryCommandDraft> = [
      { executable: "sh", args: ["a b", '"q"', "$(x);|", "  padded  ", "", "it's & <ok>"] },
      { executable: "sh", args: [`it's "both"`, `'"'`, `"'"`] },
      { executable: "", args: ["orphan"] },
      { executable: "a\tb", args: ["\t"] },
      { executable: "", args: [] },
    ];
    for (const draft of drafts) {
      expect(factoryCommandFromLine(factoryCommandLine(draft))).toStrictEqual(draft);
    }
  });
});

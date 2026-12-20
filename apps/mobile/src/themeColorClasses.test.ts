// @effect-diagnostics nodeBuiltinImport:off - scans real source files on disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

const mobileRoot = NodePath.resolve(__dirname, "..");

// Web theme colour names the phone's theme lacks; a class naming one sets no colour.
const WEB_ONLY_COLOR_NAMES = ["muted", "muted-foreground", "destructive"];
const COLOR_PREFIXES = ["text", "bg", "border", "accent"];

const themes: Record<string, Record<string, string>> = JSON.parse(
  NodeFS.readFileSync(
    NodePath.join(mobileRoot, "generated-uniwind-default-theme-variables.json"),
    "utf8",
  ),
);
const themeVariables = Object.values(themes).flatMap((theme) => Object.keys(theme));

const undefinedNames = WEB_ONLY_COLOR_NAMES.filter(
  (name) => !themeVariables.includes(`--color-${name}`),
);

const sourceFiles = NodeFS.readdirSync(NodePath.join(mobileRoot, "src"), { recursive: true })
  .map(String)
  .filter((file) => file.endsWith(".tsx"))
  .map((file) => `src/${file.split(NodePath.sep).join("/")}`)
  .sort();

describe("mobile theme colour classes", () => {
  it("names no colour the phone's theme does not define", () => {
    const found: string[] = [];
    if (undefinedNames.length > 0) {
      // A whole class only: `text-muted` matches, `text-foreground-muted` and `text-muted-x` do not.
      const pattern = new RegExp(
        `(?<![\\w-])(?:${COLOR_PREFIXES.join("|")})-(?:${undefinedNames.join("|")})(?![\\w-])`,
        "g",
      );
      for (const file of sourceFiles) {
        const source = NodeFS.readFileSync(NodePath.join(mobileRoot, file), "utf8");
        for (const match of source.matchAll(pattern)) found.push(`${file}: ${match[0]}`);
      }
    }
    expect(found).toEqual([]);
  });
});

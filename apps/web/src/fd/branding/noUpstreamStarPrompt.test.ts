// oxlint-disable effecttsgo/node-builtin-import -- a plain test that scans the source tree once.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

const SRC = NodePath.resolve(import.meta.dirname, "../..");
const STAR_PROMPT_MODULE = "components/GitHubStarPrompt.tsx";

function sourceFiles(dir: string): string[] {
  return NodeFS.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = NodePath.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

describe("upstream GitHub star prompt", () => {
  it("is not reached when a prompt is sent", () => {
    const source = NodeFS.readFileSync(
      NodePath.join(SRC, "components/chat/useComposerSend.ts"),
      "utf8",
    );
    expect(source).not.toContain("GitHubStarPrompt");
    expect(source).not.toContain("recordPromptSent");
  });

  it("is imported by no app source file", () => {
    const importers = sourceFiles(SRC)
      .map((file) => NodePath.relative(SRC, file).split(NodePath.sep).join("/"))
      .filter((file) => file !== STAR_PROMPT_MODULE && !NodePath.basename(file).includes(".test."))
      .filter((file) =>
        /from\s+["'][^"']*GitHubStarPrompt["']|import\(\s*["'][^"']*GitHubStarPrompt["']/.test(
          NodeFS.readFileSync(NodePath.join(SRC, file), "utf8"),
        ),
      );
    expect(importers).toEqual([]);
  });
});

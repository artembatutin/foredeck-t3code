import { describe, expect, it } from "vite-plus/test";

import { findLocalPath, localPathMessage } from "./localPath.ts";

const roots = ["/home/ana/code/app", "/home/ana/code/api/", "/home/ana/.t3/worktrees/app-x1"];

describe("findLocalPath", () => {
  it("finds a path under the workspace root bare, in backticks and as a link target", () => {
    expect(findLocalPath("See /home/ana/code/app/src/a.ts for it.", roots)).toBe(
      "/home/ana/code/app/src/a.ts",
    );
    expect(findLocalPath("Edit `/home/ana/code/app/src/b.ts` first.", roots)).toBe(
      "/home/ana/code/app/src/b.ts",
    );
    expect(findLocalPath("Edit [b.ts](/home/ana/code/app/src/b.ts#L4).", roots)).toBe(
      "/home/ana/code/app/src/b.ts#L4",
    );
    expect(findLocalPath("The root /home/ana/code/app.", roots)).toBe("/home/ana/code/app");
  });

  it("finds a path under another repository's root and under a worktree root", () => {
    expect(findLocalPath("`/home/ana/code/api/server.ts`", roots)).toBe(
      "/home/ana/code/api/server.ts",
    );
    expect(findLocalPath("(/home/ana/.t3/worktrees/app-x1/lib/c.ts)", roots)).toBe(
      "/home/ana/.t3/worktrees/app-x1/lib/c.ts",
    );
  });

  it("matches either slash style", () => {
    expect(findLocalPath("Open C:/Users/ana/app/src/a.ts", ["C:\\Users\\ana\\app"])).toBe(
      "C:/Users/ana/app/src/a.ts",
    );
    expect(findLocalPath("Open `C:\\Users\\ana\\app\\src\\a.ts`", ["C:/Users/ana/app"])).toBe(
      "C:\\Users\\ana\\app\\src\\a.ts",
    );
  });

  it("quotes the first path, cut to 120 characters", () => {
    const long = `/home/ana/code/app/${"x".repeat(200)}.ts`;
    expect(findLocalPath(`/home/ana/code/api/b.ts then ${long}`, roots)).toBe(
      "/home/ana/code/api/b.ts",
    );
    expect(findLocalPath(long, roots)).toHaveLength(120);
  });

  it("ignores a sibling folder that only shares a root's prefix", () => {
    expect(findLocalPath("/home/ana/code/app-old/src/a.ts", roots)).toBeUndefined();
    expect(findLocalPath("/home/ana/code/apps/a.ts", roots)).toBeUndefined();
    expect(findLocalPath("/home/ana/code/app.bak/a.ts", roots)).toBeUndefined();
  });

  it("passes relative paths, other absolute paths and URLs", () => {
    const text = [
      "Edit `src/a.ts` and [b](apps/server/b.ts).",
      "Logs are in /var/log/app.log.",
      "See https://example.com/home/ana/code/app/src/a.ts",
      "and https://github.com/acme/app/blob/main/src/a.ts.",
    ].join("\n");
    expect(findLocalPath(text, roots)).toBeUndefined();
    expect(findLocalPath("/etc/hosts", ["/", "", null, undefined])).toBeUndefined();
  });

  it("tells the agent to write repo-relative paths and drop local links", () => {
    const message = localPathMessage("/home/ana/code/app/a.ts");
    expect(message).toContain("/home/ana/code/app/a.ts");
    expect(message).toContain("relative to the repository root");
    expect(message).toContain("drop links to local files");
  });
});

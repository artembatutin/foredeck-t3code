import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";
import { resolveMobileMarkdownMediaSource } from "./markdownMediaSource";

describe("mobile Markdown draft media", () => {
  it("keeps thread authorization when a thread exists", () => {
    const threadId = ThreadId.make("markdown-thread");
    expect(
      resolveMobileMarkdownMediaSource("image.png", { threadId, workspaceRoot: "/project" }),
    ).toMatchObject({ resource: { _tag: "media-file", threadId, path: "/project/image.png" } });
  });

  it("keeps an explicit repository on nested file media and draft previews", () => {
    const target = {
      type: "thread" as const,
      threadId: ThreadId.make("thread"),
      repositoryId: "client",
    };
    expect(
      resolveMobileMarkdownMediaSource("diagram.svg", {
        workspaceRoot: "/separate/client/docs",
        repositoryTarget: target,
        threadId: undefined,
      }),
    ).toMatchObject({
      access: "environment",
      resource: {
        _tag: "repository-file",
        repositoryTarget: target,
        path: "/separate/client/docs/diagram.svg",
      },
    });
  });
});

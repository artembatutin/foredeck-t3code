import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { type WorkSource, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { createElement, type ReactNode } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { describe, expect, it, vi } from "vite-plus/test";

// GT is initialized only in the browser; this resolves its hooks to English like `m()` does.
vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  const sourceGT = await (await import("gt-react/testing")).getGT();
  const passthrough = ({ children }: { children?: unknown }) => children ?? null;
  return {
    ...gt,
    useGT: () => sourceGT,
    useMessages: () => gt.mSource,
    T: passthrough,
    Var: passthrough,
  };
});
vi.mock("../../components/ui/button", () => ({
  Button: (props: object) => createElement("button", props),
}));
vi.mock("../../components/ui/input", () => ({
  Input: (props: object) => createElement("input", props),
}));
vi.mock("../../components/ui/select", () => {
  const passthrough = ({ children }: { children?: ReactNode }) => children ?? null;
  return {
    Select: passthrough,
    SelectItem: passthrough,
    SelectPopup: passthrough,
    SelectTrigger: passthrough,
    SelectValue: passthrough,
  };
});

import { markdownStatusesDraft } from "./markdownStatuses";
import { MarkdownStatusesField } from "./MarkdownStatusesField";

const source = {
  sourceId: WorkSourceId.make("33333333-3333-4333-8333-333333333333"),
  projectId: ProjectId.make("project-1"),
  label: "Tasks",
  version: 1,
  config: { kind: "markdown", directory: "work", autoStart: true },
} as unknown as WorkSource;

describe("MarkdownStatusesField", () => {
  it("names its three columns once above the rows", () => {
    const drafts = [
      ...markdownStatusesDraft(source)!,
      { key: "new", id: "in_review", name: "In review", status: "in_progress" as const },
    ];
    let view!: ReactTestRenderer;
    act(() => {
      view = create(
        <MarkdownStatusesField
          source={source}
          drafts={drafts}
          disabled={false}
          onChange={() => undefined}
        />,
      );
    });
    const strings = view.root.findAll(() => true).flatMap((node) => node.children);
    const count = (text: string) => strings.filter((child) => child === text).length;
    expect(view.root.findAllByType("li")).toHaveLength(5);
    expect(count("Name")).toBe(1);
    expect(count("Id in the file")).toBe(1);
    expect(count("Counts as")).toBe(1);
    act(() => view.unmount());
  });
});

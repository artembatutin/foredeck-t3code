/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => {
  const item = (key: string, name: string) => ({
    ref: { sourceId: "source-a", itemId: key },
    key,
    title: `${name} item`,
    status: "todo",
    nativeStatus: { name },
  });
  return {
    passthrough: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
    items: [item("FD-1", "Backlog"), item("FD-2", "In Draft")],
    workflow: [
      { id: "1", name: "Backlog", status: "todo" },
      { id: "2", name: "In Draft", status: "todo" },
    ],
  };
});

vi.mock("react-native", () => ({ View: harness.passthrough }));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({ goBack: vi.fn() }) }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: harness.passthrough,
  AppTextInput: () => null,
}));
vi.mock("../../components/ui/ErrorBanner", () => ({ ErrorBanner: () => null }));
vi.mock("../../components/ui/ListActionRow", () => ({
  ListActionRow: (props: { label: string; leading?: ReactNode }) => (
    <div data-row={props.label}>{props.leading}</div>
  ),
}));
vi.mock("../../components/ui/ListSection", () => ({ ListSection: harness.passthrough }));
vi.mock("../../components/ui/Notice", () => ({ Notice: () => null }));
vi.mock("../../features/layout/workspace/ListFilterMenu", () => ({ ListFilterMenu: () => null }));
vi.mock("../../state/entities", () => ({ useThreadShells: () => [] }));
vi.mock("../../state/queries", () => ({ useDebouncedValue: (value: string) => value }));
// Each query answers by what it reads: one source, two items of its workflow, no links yet.
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (query: { read: string } | null) => ({
    data:
      query?.read === "sources"
        ? { sources: [{ sourceId: "source-a", label: "Jira" }] }
        : query?.read === "list"
          ? { items: harness.items }
          : query?.read === "links"
            ? { links: [] }
            : null,
    error: null,
  }),
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("./shared", () => ({
  Field: harness.passthrough,
  Rows: harness.passthrough,
  STATUS_LABELS: { todo: "To do" },
  workCommandError: () => "failed",
  WorkSheet: harness.passthrough,
}));
// Status marks draw through react-native-svg, which these tests do not load: a mark here is the
// one client-runtime chooses, in the source's workflow.
vi.mock("./WorkStatusMark", async () => {
  const { workStatusMark } = await import("@t3tools/client-runtime/fd/work-management");
  return {
    WorkStatusMark: ({
      status,
      workflow,
    }: {
      status: Parameters<typeof workStatusMark>[0];
      workflow?: Parameters<typeof workStatusMark>[1];
    }) => <i data-mark={workStatusMark(status, workflow)} />,
    useWorkStatusWorkflows: (_environmentId: unknown, sourceIds: ReadonlyArray<string>) =>
      new Map(sourceIds.map((id) => [id, harness.workflow])),
  };
});
vi.mock("./state", () => ({
  useWorkItem: () => ({ ref: undefined, item: undefined }),
  useWorkWritable: () => true,
  workCommands: { setLink: "set-link" },
  workEnvironment: {
    sources: () => ({ read: "sources" }),
    list: () => ({ read: "list" }),
    links: () => ({ read: "links" }),
  },
}));

import { WorkLinkItemSheet } from "./WorkLinkSheets";

let root: Root;
let container: HTMLElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("the Link a Work item sheet", () => {
  it("marks each item's status as its source's workflow does, as its list row", () => {
    const params = {
      environmentId: EnvironmentId.make("env-a"),
      projectId: ProjectId.make("project-a"),
      threadId: ThreadId.make("thread-a"),
    };
    act(() =>
      root.render(
        <WorkLinkItemSheet
          route={{ params } as Parameters<typeof WorkLinkItemSheet>[0]["route"]}
        />,
      ),
    );
    const marks = [...container.querySelectorAll("[data-row] [data-mark]")].map((mark) =>
      mark.getAttribute("data-mark"),
    );
    expect(marks).toEqual(["draft", "draft-1"]);
  });
});

import { type FactoryFinished, factoryFinished } from "@t3tools/client-runtime/fd/factory";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import type { ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

// GT is initialized only in the browser; its <T> renders the English source here.
vi.mock("gt-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("gt-react")>()),
  T: ({ children }: { children?: unknown }) => children ?? null,
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("../list-rows", () => ({
  FdListRow: ({ title }: { title: ReactNode }) => <div data-row="">{title}</div>,
}));
vi.mock("./FactoryStatusBadge", () => ({ FactoryStatusBadge: () => null }));

const { FinishedRecently } = await import("./FactoryFinishedSection");

const environmentId = EnvironmentId.make("env-a");
const projectId = ProjectId.make("project-a");
const sourceId = WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4");
const nowMs = Date.parse("2026-12-05T15:00:00.000Z");

const ended = (id: string, status: "done" | "cancelled", pullRequest?: number) =>
  ({
    deliveryId: FactoryDeliveryId.make(id),
    projectId,
    itemRef: { sourceId, itemId: WorkItemId.make(id) },
    status,
    ...(pullRequest === undefined
      ? {}
      : { pullRequest: { number: pullRequest, url: `https://example.test/pull/${pullRequest}` } }),
    startedAt: "2026-12-05T10:00:00.000Z",
    endedAt: "2026-12-05T14:52:00.000Z",
    stage: "follow_through",
  }) as const;

/** Two merged and one cancelled listed, out of 61 the server counts. */
const truncated = factoryFinished(
  [
    {
      environmentId,
      deliveries: [
        ended("merged-1", "done", 9),
        ended("merged-2", "done"),
        ended("gone", "cancelled"),
      ],
      done: 60,
      cancelled: 1,
    },
  ],
  nowMs,
);

let renderer: ReactTestRenderer | undefined;

afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
});

const render = (finished: FactoryFinished) => {
  act(() => {
    renderer = create(<FinishedRecently finished={finished} />);
  });
  return renderer!;
};

const textOf = (node: ReactTestInstance): string =>
  node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");

const rows = (tree: ReactTestRenderer) =>
  tree.root.findAll((node) => node.props["data-row"] !== undefined && node.type === "div");

/** The section's text outside its heading and its rows. */
const besideHeading = (tree: ReactTestRenderer) => {
  const all = textOf(tree.root);
  const heading = textOf(tree.root.findByType("h2"));
  return rows(tree).reduce((text, row) => text.replace(textOf(row), ""), all.replace(heading, ""));
};

describe("FinishedRecently", () => {
  it("says what finished on one heading line, the fold closed, with no note before it opens", () => {
    const tree = render(truncated);
    expect(tree.root.findAllByType("h2").map(textOf)).toEqual([
      "Finished in the last 24 hours· 60 merged · 1 cancelled· newest PR #9, 8m ago",
    ]);
    // Only what did not merge is listed, and nothing else is said beside the heading.
    expect(rows(tree).map(textOf)).toEqual(["gone"]);
    expect(besideHeading(tree)).toBe("");
  });

  it("lists what merged and ends the opened list with the note that it is cut", () => {
    const tree = render(truncated);
    const fold = tree.root.findByType("button");
    expect(fold.props["aria-expanded"]).toBe(false);
    act(() => fold.props.onClick());
    expect(fold.props["aria-expanded"]).toBe(true);
    expect(rows(tree).map(textOf)).toEqual(["gone", "merged-1", "merged-2"]);
    const section = tree.root.findByType("section");
    const last = section.children.at(-1) as ReactTestInstance;
    expect(textOf(last)).toBe("Showing the newest 3 of 61.");
  });

  it("leaves the note out of an opened list the server did not cut", () => {
    const tree = render(
      factoryFinished(
        [{ environmentId, deliveries: [ended("merged-1", "done", 9)], done: 1, cancelled: 0 }],
        nowMs,
      ),
    );
    act(() => tree.root.findByType("button").props.onClick());
    expect(rows(tree).map(textOf)).toEqual(["merged-1"]);
    expect(besideHeading(tree)).toBe("");
  });

  it("draws no fold when nothing merged", () => {
    const tree = render(
      factoryFinished(
        [{ environmentId, deliveries: [ended("gone", "cancelled")], done: 0, cancelled: 1 }],
        nowMs,
      ),
    );
    expect(tree.root.findAllByType("button")).toEqual([]);
    expect(tree.root.findAllByType("h2").map(textOf)).toEqual([
      "Finished in the last 24 hours· 1 cancelled",
    ]);
  });
});

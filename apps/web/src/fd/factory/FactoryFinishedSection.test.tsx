import { type FactoryFinished, factoryFinished } from "@t3tools/client-runtime/fd/factory";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import type { ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { forgetKeptValues } from "../kept-place";

// GT is initialized only in the browser; its <T> renders the English source here.
vi.mock("gt-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("gt-react")>()),
  T: ({ children }: { children?: unknown }) => children ?? null,
  Var: ({ children }: { children?: unknown }) => children ?? null,
}));
const navigation = vi.hoisted(() => ({ navigate: (() => {}) as (options: unknown) => unknown }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigation.navigate }));
vi.mock("../list-rows", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../list-rows")>()),
  FdListRow: (props: {
    title: ReactNode;
    glyph: ReactNode;
    meta: ReactNode;
    status?: ReactNode;
    onSelect?: () => void;
  }) => (
    <div data-row="" onClick={props.onSelect}>
      {props.glyph}
      <span data-title="">{props.title}</span>
      <span data-meta="">{props.meta}</span>
      <span data-status="">{props.status}</span>
    </div>
  ),
}));

const { FinishedRecently } = await import("./FactoryFinishedSection");
const { validateFactorySearch } = await import("./projectFilter");
const { validateWorkSearch, workItemCloseGoesBack } = await import("../work-management");
const { createMemoryHistory, createRootRoute, createRoute, createRouter } =
  await vi.importActual<typeof import("@tanstack/react-router")>("@tanstack/react-router");

const environmentId = EnvironmentId.make("env-a");
const projectId = ProjectId.make("project-a");
const sourceId = WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4");
const nowMs = Date.parse("2026-12-05T15:00:00.000Z");

const ended = (
  id: string,
  status: "done" | "cancelled",
  endedAt: string,
  extra: { pullRequest?: number; itemDone?: true } = {},
) =>
  ({
    deliveryId: FactoryDeliveryId.make(id),
    projectId,
    itemRef: { sourceId, itemId: WorkItemId.make(id) },
    status,
    ...(extra.pullRequest === undefined
      ? {}
      : {
          pullRequest: {
            number: extra.pullRequest,
            url: `https://example.test/pull/${extra.pullRequest}`,
          },
        }),
    ...(extra.itemDone === undefined ? {} : { itemDone: extra.itemDone }),
    startedAt: "2026-12-05T10:00:00.000Z",
    endedAt,
    stage: status === "done" ? "follow_through" : "integrate",
  }) as const;

/** Ten ended a minute apart, newest first: merged, cancelled and one merged by hand mixed. */
const ten = Array.from({ length: 10 }, (_, index) => {
  const endedAt = new Date(Date.parse("2026-12-05T14:50:00.000Z") - index * 60_000).toISOString();
  return index === 1
    ? ended(`d${index}`, "cancelled", endedAt)
    : index === 2
      ? ended(`d${index}`, "cancelled", endedAt, { pullRequest: 65, itemDone: true })
      : ended(`d${index}`, "done", endedAt, { pullRequest: 100 + index });
});

let renderer: ReactTestRenderer | undefined;

afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
  forgetKeptValues();
  navigation.navigate = () => {};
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
const titles = (tree: ReactTestRenderer) =>
  rows(tree).map((row) => textOf(row.find((node) => node.props["data-title"] !== undefined)));
const showMore = (tree: ReactTestRenderer) =>
  tree.root.findAll((node) => node.type === "button" && textOf(node).startsWith("Show "));

describe("FinishedRecently", () => {
  it("lists merged and not merged together, newest first, cut at eight with a line that shows the rest and takes it away", () => {
    const tree = render(
      factoryFinished([{ environmentId, deliveries: ten, done: 8, cancelled: 2 }], nowMs),
    );
    expect(tree.root.findAllByType("h2").map(textOf)).toEqual([
      "Finished in the last 24 hours · 9 merged · 1 cancelled",
    ]);
    expect(titles(tree)).toEqual(["d0", "d1", "d2", "d3", "d4", "d5", "d6", "d7"]);
    const [button] = showMore(tree);
    expect(textOf(button!)).toBe("Show 2 more");
    act(() => button!.props.onClick());
    expect(titles(tree)).toEqual(["d0", "d1", "d2", "d3", "d4", "d5", "d6", "d7", "d8", "d9"]);
    expect(textOf(showMore(tree)[0]!)).toBe("Show fewer");
    act(() => showMore(tree)[0]!.props.onClick());
    expect(titles(tree)).toHaveLength(8);
  });

  it("names the newest PR in the heading only while its row is cut off", () => {
    const cancelledFirst = [
      ...Array.from({ length: 8 }, (_, index) =>
        ended(
          `c${index}`,
          "cancelled",
          new Date(Date.parse("2026-12-05T14:50:00.000Z") - index * 60_000).toISOString(),
        ),
      ),
      ended("m0", "done", "2026-12-05T14:40:00.000Z", { pullRequest: 200 }),
    ];
    const tree = render(factoryFinished([{ environmentId, deliveries: cancelledFirst }], nowMs));
    const heading = () => tree.root.findAllByType("h2").map(textOf);
    expect(heading()).toEqual([
      "Finished in the last 24 hours · 1 merged · 8 cancelled · newest PR #200, 20m ago",
    ]);
    act(() => showMore(tree)[0]!.props.onClick());
    expect(titles(tree).at(-1)).toBe("m0");
    expect(heading()).toEqual(["Finished in the last 24 hours · 1 merged · 8 cancelled"]);
  });

  it("marks each row by how it ended, mutes a cancelled one and shows no status pill", () => {
    const tree = render(factoryFinished([{ environmentId, deliveries: ten.slice(0, 3) }], nowMs));
    const marks = rows(tree).map(
      (row) => row.find((node) => node.props.role === "img").props["aria-label"],
    );
    expect(marks).toEqual(["Merged", "Cancelled", "Merged by hand"]);
    const mutedTitles = rows(tree).map(
      (row) =>
        row.find((node) => node.props["data-title"] !== undefined).children[0] as ReactTestInstance,
    );
    expect(mutedTitles.map((title) => title.props.className)).toEqual([
      undefined,
      "text-muted-foreground",
      undefined,
    ]);
    const statuses = tree.root.findAll((node) => node.props["data-status"] !== undefined);
    expect(statuses.map((status) => status.children)).toEqual([[], [], []]);
  });

  it("links the pull request number in the meta line and leaves the rest plain", () => {
    const tree = render(factoryFinished([{ environmentId, deliveries: ten.slice(0, 3) }], nowMs));
    const metas = rows(tree).map((row) =>
      row.find((node) => node.props["data-meta"] !== undefined),
    );
    expect(metas.map(textOf)).toEqual([
      "PR #100 · 10m ago · took 4h 50m",
      "Stopped at Review · 11m ago",
      "PR #65 · merged by hand · 12m ago",
    ]);
    expect(metas[0]!.findAllByType("a").map((link) => [textOf(link), link.props.href])).toEqual([
      ["PR #100", "https://example.test/pull/100"],
    ]);
    expect(metas[1]!.findAllByType("a")).toEqual([]);
  });

  it("ends the list with the note that the server cut it, only once all of it shows", () => {
    const cut = factoryFinished(
      [{ environmentId, deliveries: ten, done: 60, cancelled: 2 }],
      nowMs,
    );
    const tree = render(cut);
    expect(textOf(tree.root)).not.toContain("Showing the newest");
    act(() => showMore(tree)[0]!.props.onClick());
    expect(textOf(tree.root).endsWith("Showing the newest 10 of 62.")).toBe(true);
  });

  it("draws no such line for a short list", () => {
    const tree = render(factoryFinished([{ environmentId, deliveries: ten.slice(0, 2) }], nowMs));
    expect(showMore(tree)).toEqual([]);
    expect(titles(tree)).toEqual(["d0", "d1"]);
  });
});

describe("an item opened from a finished row", () => {
  const chip = "env-a:project-a";
  const appRouter = async (initial: string) => {
    const root = createRootRoute();
    const router = createRouter({
      routeTree: root.addChildren([
        createRoute({
          getParentRoute: () => root,
          path: "factory",
          validateSearch: validateFactorySearch,
        }),
        createRoute({
          getParentRoute: () => root,
          path: "work",
          validateSearch: validateWorkSearch,
        }),
      ]),
      history: createMemoryHistory({ initialEntries: [initial] }),
    });
    await router.load();
    navigation.navigate = (options) => router.navigate(options as never);
    return router;
  };
  /** What the item panel's close button and Escape do. */
  const closeItem = async (router: Awaited<ReturnType<typeof appRouter>>) => {
    const search = router.state.location.search as Parameters<typeof workItemCloseGoesBack>[0];
    if (workItemCloseGoesBack(search, router.history.canGoBack())) router.history.back();
    else
      await router.navigate({
        to: "/work",
        search: { ...search, back: undefined, item: undefined } as never,
      });
    await router.load();
  };
  const openFirstRow = async () => {
    const tree = render(factoryFinished([{ environmentId, deliveries: ten.slice(0, 1) }], nowMs));
    await act(async () => rows(tree)[0]!.props.onClick());
  };

  it("returns to Factory with the same project chip when it closes", async () => {
    const router = await appRouter(`/factory?project=${chip}`);
    await openFirstRow();
    expect(router.state.location.pathname).toBe("/work");
    expect(router.state.location.search).toMatchObject({ item: `${sourceId}:d0` });

    await closeItem(router);
    expect(router.state.location.pathname).toBe("/factory");
    expect(router.state.location.search).toEqual({ project: chip });
  });

  it("stays in Work when the item was opened from Work", async () => {
    const router = await appRouter("/factory");
    await router.navigate({ to: "/work", search: { project: chip } });
    await router.navigate({
      to: "/work",
      search: { project: chip, item: `${sourceId}:d0` },
      replace: true,
    });

    await closeItem(router);
    expect(router.state.location.pathname).toBe("/work");
    expect(router.state.location.search).toEqual({ project: chip });
  });

  it("stays in Work when nothing is left to go back to", async () => {
    const router = await appRouter(`/work?project=${chip}&item=${sourceId}:d0&back=true`);
    expect(router.history.canGoBack()).toBe(false);

    await closeItem(router);
    expect(router.state.location.pathname).toBe("/work");
    expect(router.state.location.search).toEqual({ project: chip });
  });
});

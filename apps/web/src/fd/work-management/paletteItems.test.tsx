import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { workStatusMark } from "@t3tools/client-runtime/fd/work-management";
import type { ReactElement } from "react";

import type { WorkPaletteGroups } from "./paletteItems";

const fixture = vi.hoisted(() => ({
  navigate: vi.fn(async (_to: unknown) => {}),
  projects: [] as Array<{ environmentId: string; id: string; title: string }>,
  items: [] as Array<Record<string, unknown>>,
  failed: false,
  waiting: false,
  workflow: [
    { id: "1", name: "Backlog", status: "todo" },
    { id: "2", name: "In Draft", status: "todo" },
  ],
  searches: [] as Array<string | undefined>,
  sourceReads: 0,
}));

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => fixture.navigate }));
vi.mock("./workProjects", () => ({ useWorkProjects: () => fixture.projects }));
vi.mock("./shared", () => ({ WorkStatusMark: () => null }));
vi.mock("./state", () => ({
  workSupportAtom: Atom.make(new Map()),
  workEnvironment: {
    workflows: () =>
      Atom.make({
        statuses: new Map([["source-a", fixture.workflow]]),
        priorities: new Map(),
        waiting: false,
      }),
    sources: () => {
      fixture.sourceReads += 1;
      return Atom.make(
        AsyncResult.success({ sources: [{ sourceId: "source-a", kind: "markdown" }] }),
      );
    },
    pagedList: (input: { search?: string }) => {
      fixture.searches.push(input.search);
      return Atom.make([
        {
          sourceId: "source-a",
          pages: {
            items: fixture.items,
            nextCursor: null,
            waiting: fixture.waiting,
            failed: fixture.failed,
            stale: false,
            updatedAt: 1,
          },
        },
      ]);
    },
  },
}));

const { useWorkPaletteItems } = await import("./paletteItems");

const environmentId = EnvironmentId.make("env-a");
const item = (key: string, title: string) => ({
  ref: { sourceId: "source-a", itemId: `${key}.md` },
  key,
  title,
  status: "todo",
  nativeStatus: null,
});

const markOf = (props: {
  status: Parameters<typeof workStatusMark>[0];
  workflow?: Parameters<typeof workStatusMark>[1];
}) => workStatusMark(props.status, props.workflow);

let renderer: ReactTestRenderer | null = null;
let groups: WorkPaletteGroups | null = null;
/** Every Work group the palette shows, leading or trailing. */
let group: WorkPaletteGroups["leading"] = null;
function Probe({
  query,
  onGroups,
}: {
  query: string;
  onGroups: (shown: WorkPaletteGroups) => void;
}) {
  onGroups(useWorkPaletteItems(query, true));
  return null;
}
const type = (query: string) =>
  act(() => {
    const element = createElement(Probe, {
      query,
      onGroups: (shown) => {
        groups = shown;
        group = shown.leading ?? shown.trailing;
      },
    });
    if (renderer === null) renderer = create(element);
    else renderer.update(element);
  });
const pause = () =>
  act(() => {
    vi.advanceTimersByTime(250);
  });

beforeEach(() => {
  vi.useFakeTimers();
  fixture.navigate.mockClear();
  fixture.projects = [{ environmentId, id: ProjectId.make("project-a"), title: "Foredeck" }];
  fixture.items = [
    item("fd-other", "Mentions fd-he4qwg"),
    item("fd-he4qwg", "Palette finds items"),
  ];
  fixture.failed = false;
  fixture.waiting = false;
  fixture.searches = [];
  fixture.sourceReads = 0;
});

afterEach(() => {
  act(() => renderer?.unmount());
  renderer = null;
  groups = null;
  group = null;
  vi.useRealTimers();
});

describe("useWorkPaletteItems", () => {
  it("marks each item's status as its source's workflow does, as its list row", () => {
    fixture.items = [
      { ...item("fd-draft01", "Backlog draft"), nativeStatus: { name: "Backlog" } },
      { ...item("fd-draft02", "Written draft"), nativeStatus: { name: "In Draft" } },
    ];
    type("draft");
    pause();
    const marks = group?.items.map(({ icon }) => {
      const { status, workflow } = (icon as ReactElement<Parameters<typeof markOf>[0]>).props;
      return markOf({ status, workflow });
    });
    expect(marks).toEqual(["draft", "draft-1"]);
  });

  it("leads the palette with the item named by the typed key and opens it in its project", async () => {
    type("fd-he4qwg");
    pause();
    // One unlabelled row, the size of the placeholder it replaces; other matches trail.
    expect(groups?.leading?.label).toBe("");
    expect(groups?.leading?.items).toHaveLength(1);
    const first = groups?.leading?.items[0];
    expect(first?.title).toBe("Palette finds items");
    expect(groups?.trailing?.label).toBe("Work items");
    expect(groups?.trailing?.items.map(({ title }) => title)).toEqual(["Mentions fd-he4qwg"]);
    if (first?.kind !== "action") throw new Error("expected an action row");
    await first.run();
    expect(fixture.navigate).toHaveBeenCalledWith({
      to: "/work",
      search: { project: "env-a:project-a", item: "source-a:fd-he4qwg.md" },
    });
  });

  it("leads with one row however many items share the key", () => {
    fixture.items = [item("fd-twin01", "First twin"), item("fd-twin01", "Second twin")];
    type("fd-twin01");
    pause();
    expect(groups?.leading?.items.map(({ title }) => title)).toEqual(["First twin"]);
    expect(groups?.trailing?.items.map(({ title }) => title)).toEqual(["Second twin"]);
  });

  it("names a key in any letter case", () => {
    type("FD-HE4QWG");
    pause();
    expect(groups?.leading?.items[0]?.title).toBe("Palette finds items");
  });

  it("keeps other matches after the palette's own groups", () => {
    type("palette");
    pause();
    expect(groups?.leading).toBeNull();
    expect(groups?.trailing?.items.map(({ title }) => title)).toEqual([
      "Mentions fd-he4qwg",
      "Palette finds items",
    ]);
  });

  it("holds the leading place with one disabled row while Work looks a key up", () => {
    type("fd-st0019");
    expect(groups?.trailing).toBeNull();
    expect(groups?.leading?.label).toBe("");
    expect(groups?.leading?.items).toHaveLength(1);
    expect(groups?.leading?.items[0]).toMatchObject({
      title: "Looking in Work…",
      description: "Work items",
      disabled: true,
    });
  });

  it("keeps the placeholder until a source that is still reading answers", () => {
    fixture.waiting = true;
    fixture.items = [];
    type("fd-wait01");
    pause();
    expect(groups?.leading?.items[0]?.title).toBe("Looking in Work…");
  });

  it("keeps the placeholder above matches that arrived while a source still reads", () => {
    fixture.waiting = true;
    type("fd-part01");
    pause();
    expect(groups?.leading?.value).not.toBe(groups?.trailing?.value);
    expect(groups?.leading?.items[0]?.title).toBe("Looking in Work…");
    expect(groups?.trailing?.items).toHaveLength(2);
  });

  it("drops the placeholder when Work answers without the key", () => {
    type("fd-none01");
    pause();
    expect(groups?.leading).toBeNull();
    expect(groups?.trailing?.items).toHaveLength(2);
  });

  it("shows no placeholder for text that is not a key", () => {
    type("palette finds");
    expect(groups?.leading).toBeNull();
    type("fd");
    expect(groups?.leading).toBeNull();
  });

  it("searches once for keystrokes inside the debounce", () => {
    for (const query of ["fd", "fd-", "fd-h", "fd-he"]) {
      type(query);
      act(() => {
        vi.advanceTimersByTime(100);
      });
    }
    expect(fixture.searches).toEqual([]);
    pause();
    expect(fixture.searches).toEqual(["fd-he"]);
  });

  it("does not search after the palette closes mid-debounce", () => {
    type("fd-he");
    act(() => renderer?.unmount());
    renderer = null;
    pause();
    expect(fixture.searches).toEqual([]);
  });

  it("waits for two characters", () => {
    type("f");
    pause();
    expect(group).toBeNull();
    expect(fixture.searches).toEqual([]);
  });

  it("adds no group where no environment offers Work", () => {
    fixture.projects = [];
    type("fd-he4qwg");
    pause();
    expect(group).toBeNull();
    expect(fixture.sourceReads).toBe(0);
    expect(fixture.searches).toEqual([]);
  });

  it("shows nothing when the read fails", () => {
    fixture.failed = true;
    // A search no other test makes, so the palette's read is not one an earlier test kept.
    type("palette finds");
    pause();
    expect(group).toBeNull();
  });

  it("lists at most eight items", () => {
    fixture.items = Array.from({ length: 12 }, (_, index) => item(`fd-${index}`, `Item ${index}`));
    type("item");
    pause();
    expect(group?.items).toHaveLength(8);
  });
});

import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { CommandPaletteGroup } from "../../components/CommandPalette.logic";

const fixture = vi.hoisted(() => ({
  navigate: vi.fn(async (_to: unknown) => {}),
  projects: [] as Array<{ environmentId: string; id: string; title: string }>,
  items: [] as Array<Record<string, unknown>>,
  failed: false,
  searches: [] as Array<string | undefined>,
  sourceReads: 0,
}));

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => fixture.navigate }));
vi.mock("./workProjects", () => ({ useWorkProjects: () => fixture.projects }));
vi.mock("./shared", () => ({ WorkStatusMark: () => null }));
vi.mock("./state", () => ({
  workEnvironment: {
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
            waiting: false,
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

let renderer: ReactTestRenderer | null = null;
let group: CommandPaletteGroup | null = null;
function Probe({
  query,
  onGroup,
}: {
  query: string;
  onGroup: (shown: CommandPaletteGroup | null) => void;
}) {
  onGroup(useWorkPaletteItems(query, true));
  return null;
}
const type = (query: string) =>
  act(() => {
    const element = createElement(Probe, {
      query,
      onGroup: (shown) => {
        group = shown;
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
  fixture.searches = [];
  fixture.sourceReads = 0;
});

afterEach(() => {
  act(() => renderer?.unmount());
  renderer = null;
  group = null;
  vi.useRealTimers();
});

describe("useWorkPaletteItems", () => {
  it("lists the item named by the typed key first and opens it in its project", async () => {
    type("fd-he4qwg");
    pause();
    expect(group?.label).toBe("Work items");
    const first = group?.items[0];
    expect(first?.title).toBe("Palette finds items");
    expect(group?.items).toHaveLength(2);
    if (first?.kind !== "action") throw new Error("expected an action row");
    await first.run();
    expect(fixture.navigate).toHaveBeenCalledWith({
      to: "/work",
      search: { project: "env-a:project-a", item: "source-a:fd-he4qwg.md" },
    });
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

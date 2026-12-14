import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { openCommandPalette } from "../../commandPaletteBus";
import { useCommandPaletteStore } from "../../commandPaletteStore";
import { CommandPalette } from "../../components/CommandPalette";

const work = vi.hoisted(() => ({
  items: [] as Array<Record<string, unknown>>,
  waiting: false,
  messageQuery: "",
  openMessage: vi.fn(async () => undefined),
}));
vi.mock("./workProjects", () => ({
  useWorkProjects: () => [{ environmentId: "local", id: "app", title: "App" }],
}));
vi.mock("./state", async (original) => {
  const actual = await original<typeof import("./state")>();
  const { AsyncResult, Atom } = await import("effect/reactivity");
  return {
    ...actual,
    workEnvironment: {
      ...actual.workEnvironment,
      sources: () =>
        Atom.make(AsyncResult.success({ sources: [{ sourceId: "source-a", kind: "markdown" }] })),
      pagedList: () =>
        Atom.make([
          {
            sourceId: "source-a",
            pages: {
              items: work.items,
              nextCursor: null,
              waiting: work.waiting,
              failed: false,
              stale: false,
              updatedAt: 1,
            },
          },
        ]),
    },
  };
});
// A thread whose messages mention the typed text, as the server's message search finds it.
vi.mock("../../components/CommandPaletteThreadItems", async (original) => {
  const actual = await original<typeof import("../../components/CommandPaletteThreadItems")>();
  return {
    ...actual,
    useCommandPaletteThreadItems: (
      input: Parameters<typeof actual.useCommandPaletteThreadItems>[0],
    ) => {
      const result = actual.useCommandPaletteThreadItems(input);
      if (input.threadSearchQuery !== work.messageQuery) return result;
      return {
        ...result,
        threadMessageItems: [
          {
            kind: "action" as const,
            value: "thread:local:release-loop:message",
            searchTerms: [],
            title: "Release loop",
            icon: null,
            run: work.openMessage,
          },
        ],
      };
    },
  };
});

function setup(input: {
  query: string;
  items?: Array<Record<string, unknown>>;
  waiting?: boolean;
}) {
  useCommandPaletteStore.setState(useCommandPaletteStore.getInitialState(), true);
  work.items = input.items ?? [];
  work.waiting = input.waiting ?? false;
  work.messageQuery = input.query;
  work.openMessage.mockClear();
}

describe("the palette's Work items", () => {
  it("highlights the Work item named by the typed key above message matches", async () => {
    setup({
      query: "fd-st0019",
      items: [
        {
          ref: { sourceId: "source-a", itemId: "fd-st0019.md" },
          key: "fd-st0019",
          title: "Ship the release loop",
          status: "todo",
          nativeStatus: null,
        },
      ],
    });
    await using screen = await render(<CommandPalette>{null}</CommandPalette>);

    await act(() => openCommandPalette({ query: "fd-st0019" }));
    const workRow = page.getByRole("option", { name: /Ship the release loop/ });
    const messageRow = page.getByRole("option", { name: /^Release loop$/ });
    await expect.element(workRow).toBeVisible();
    await expect.element(messageRow).toBeVisible();
    // The list is virtualized, so rows are ordered by where they sit, not by DOM order.
    expect(workRow.element().getBoundingClientRect().top).toBeLessThan(
      messageRow.element().getBoundingClientRect().top,
    );
    await expect.element(workRow).toHaveAttribute("data-highlighted");

    await userEvent.keyboard("{Enter}");
    expect(work.openMessage).not.toHaveBeenCalled();
    await expect.poll(() => screen.router?.state.location.pathname).toBe("/work");
  });

  it("holds the Work item's place with one row while Work looks the key up", async () => {
    setup({ query: "fd-st0020", waiting: true });
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

    await act(() => openCommandPalette({ query: "fd-st0020" }));
    const looking = page.getByText("Looking in Work…");
    const messageRow = page.getByRole("option", { name: /^Release loop$/ });
    await expect.element(looking).toBeVisible();
    await expect.element(messageRow).toHaveAttribute("data-highlighted");
    expect(looking.element().getBoundingClientRect().top).toBeLessThan(
      messageRow.element().getBoundingClientRect().top,
    );
  });
});

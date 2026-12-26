import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { AppAtomRegistryProvider, appAtomRegistry } from "../../rpc/atomRegistry";
import { openCommandPalette } from "../../commandPaletteBus";
import { useCommandPaletteStore } from "../../commandPaletteStore";
// The host loads the dialog on its first open; the Work mocks fill in as it loads.
import "../../components/CommandPalette";
import { CommandPalette } from "../../components/CommandPaletteHost";

const work = vi.hoisted(() => ({
  messageQuery: "",
  openMessage: vi.fn(async () => undefined),
}));
const listed = vi.hoisted(() => ({
  // Set once the mocked state module loads; tests write it through the app's registry.
  answer: null as unknown as import("effect/reactivity").Atom.Writable<{
    readonly items: ReadonlyArray<Record<string, unknown>>;
    readonly waiting: boolean;
  }>,
}));
vi.mock("./workProjects", () => ({
  useWorkProjects: () => [{ environmentId: "local", id: "app", title: "App" }],
}));
vi.mock("./state", async (original) => {
  const actual = await original<typeof import("./state")>();
  const { AsyncResult, Atom } = await import("effect/reactivity");
  listed.answer = Atom.keepAlive(
    Atom.make<{
      readonly items: ReadonlyArray<Record<string, unknown>>;
      readonly waiting: boolean;
    }>({ items: [], waiting: false }),
  );
  return {
    ...actual,
    workEnvironment: {
      ...actual.workEnvironment,
      sources: () =>
        Atom.make(AsyncResult.success({ sources: [{ sourceId: "source-a", kind: "markdown" }] })),
      pagedList: () =>
        Atom.readable((get) => {
          const { items, waiting } = get(listed.answer);
          return [
            {
              sourceId: "source-a",
              pages: {
                items,
                nextCursor: null,
                waiting,
                failed: false,
                stale: false,
                updatedAt: 1,
              },
            },
          ];
        }),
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

const workItem = (key: string, title: string) => ({
  ref: { sourceId: "source-a", itemId: `${key}.md` },
  key,
  title,
  status: "todo",
  nativeStatus: null,
});

// The test drives Work's answer through the registry the palette reads.
const palette = () => (
  <AppAtomRegistryProvider>
    <CommandPalette>{null}</CommandPalette>
  </AppAtomRegistryProvider>
);

function setup(input: {
  query: string;
  items?: Array<Record<string, unknown>>;
  waiting?: boolean;
}) {
  useCommandPaletteStore.setState(useCommandPaletteStore.getInitialState(), true);
  appAtomRegistry.set(listed.answer, { items: input.items ?? [], waiting: input.waiting ?? false });
  work.messageQuery = input.query;
  work.openMessage.mockClear();
}

describe("the palette's Work items", () => {
  it("highlights the Work item named by the typed key above message matches", async () => {
    setup({
      query: "fd-st0019",
      items: [workItem("fd-st0019", "Ship the release loop")],
    });
    await using screen = await render(palette());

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
    await using _screen = await render(palette());

    await act(() => openCommandPalette({ query: "fd-st0020" }));
    const looking = page.getByText("Looking in Work…");
    const messageRow = page.getByRole("option", { name: /^Release loop$/ });
    await expect.element(looking).toBeVisible();
    await expect.element(messageRow).toHaveAttribute("data-highlighted");
    expect(looking.element().getBoundingClientRect().top).toBeLessThan(
      messageRow.element().getBoundingClientRect().top,
    );
  });

  it("keeps the rows under the placeholder in place when the item arrives", async () => {
    setup({ query: "fd-st0021", waiting: true });
    await using _screen = await render(palette());

    await act(() => openCommandPalette({ query: "fd-st0021" }));
    const messageRow = page.getByRole("option", { name: /^Release loop$/ });
    await expect.element(page.getByText("Looking in Work…")).toBeVisible();
    await expect.element(messageRow).toBeVisible();
    const before = messageRow.element().getBoundingClientRect().top;

    await act(() =>
      appAtomRegistry.set(listed.answer, {
        items: [
          workItem("fd-st0021", "Ship the release loop"),
          workItem("fd-other", "Mentions fd-st0021"),
        ],
        waiting: false,
      }),
    );
    const workRow = page.getByRole("option", { name: /Ship the release loop/ });
    await expect.element(workRow).toHaveAttribute("data-highlighted");
    await expect.element(page.getByText("Looking in Work…")).not.toBeInTheDocument();
    expect(messageRow.element().getBoundingClientRect().top).toBe(before);
  });
});

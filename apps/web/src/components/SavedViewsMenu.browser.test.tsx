import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { act, render, type Screen } from "../../test/render";
import type { PullRequestListPreferences } from "./pullRequest/pullRequestListPreferences";
import { PULL_REQUEST_SAVED_VIEWS } from "./pullRequest/pullRequestSavedViews";
import { SavedViewsMenu, type SavedView } from "./SavedViewsMenu";

const PULL_REQUEST_SAVED_VIEWS_KEY = PULL_REQUEST_SAVED_VIEWS.storageKey;

const { toastAdd } = vi.hoisted(() => ({ toastAdd: vi.fn() }));
vi.mock("./ui/toast", () => ({ toastManager: { add: toastAdd, close: vi.fn() } }));

const reviewing = {
  involvement: "reviewing",
  state: "open",
  q: "bug",
  draft: "hide",
  sort: "updated",
} as const satisfies PullRequestListPreferences;

function setup() {
  localStorage.clear();
  const onApply = vi.fn();
  toastAdd.mockClear();
  return {
    onApply,
    menu: (preferences: PullRequestListPreferences = reviewing) => (
      <SavedViewsMenu kind={PULL_REQUEST_SAVED_VIEWS} preferences={preferences} onApply={onApply} />
    ),
    [Symbol.dispose]() {
      localStorage.clear();
      vi.restoreAllMocks();
    },
  };
}

const viewsButton = (screen: Screen) =>
  screen.container.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!;

async function openMenu(screen: Screen) {
  await act(() => viewsButton(screen).click());
}

async function choose(label: string) {
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (element) => element.textContent === label,
  );
  expect(item, label).toBeDefined();
  await act(() => item!.click());
}

const dialogText = () => document.querySelector('[role="dialog"]')?.textContent ?? "";

async function nameView(name: string) {
  const input = document.querySelector<HTMLInputElement>("input")!;
  await act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, name);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function submit() {
  await act(() =>
    document
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
}

function storedViews(): ReadonlyArray<SavedView<PullRequestListPreferences>> {
  return JSON.parse(localStorage.getItem(PULL_REQUEST_SAVED_VIEWS_KEY) ?? "[]");
}

describe("SavedViewsMenu", () => {
  it("saves a named filter setup and restores it after remounting", async () => {
    using fixture = setup();
    const { menu } = fixture;
    await using first = await render(menu());
    await openMenu(first);
    await choose("Save current view…");
    expect(document.querySelector("input")?.value).toBe("PRs Requesting My Review");
    expect(dialogText()).toContain("Save your search, filters, and sort order on this device.");
    await submit();
    expect(storedViews()).toEqual([
      { id: expect.any(String), name: "PRs Requesting My Review", preferences: reviewing },
    ]);

    await first.unmount();
    const merged = { involvement: "all", state: "merged", checks: "failing" } as const;
    await using screen = await render(menu(merged));
    await openMenu(screen);
    await choose("PRs Requesting My Review");
    expect(fixture.onApply).toHaveBeenCalledExactlyOnceWith(reviewing);
  });

  it("updates, renames, and deletes a view without affecting another saved view", async () => {
    using fixture = setup();
    const { menu } = fixture;
    localStorage.setItem(
      PULL_REQUEST_SAVED_VIEWS_KEY,
      JSON.stringify([
        { id: "reviewing", name: "Review queue", preferences: reviewing },
        { id: "authored", name: "My PRs", preferences: { involvement: "authored", state: "open" } },
      ]),
    );
    await using screen = await render(menu());
    await openMenu(screen);
    await choose("Review queue");
    await screen.rerender(menu({ ...reviewing, checks: "passing" }));
    await openMenu(screen);
    await choose("Update saved view");
    expect(storedViews()[0]?.preferences.checks).toBe("passing");
    await openMenu(screen);
    await choose("Rename view…");
    expect(dialogText()).toContain("Its search, filters, and sort order stay as saved.");
    expect(dialogText()).not.toContain("Save your search, filters, and sort order on this device.");
    await nameView("My PRs");
    expect(document.body.textContent).toContain("A view with this name already exists.");
    await nameView("  Ready to review  ");
    await submit();
    expect(storedViews()[0]?.name).toBe("Ready to review");
    await openMenu(screen);
    await choose("Delete view");
    expect(storedViews().map((view) => view.id)).toEqual(["authored"]);
  });

  const twoViews = [
    { id: "reviewing", name: "Review queue", preferences: reviewing },
    { id: "authored", name: "My PRs", preferences: { involvement: "authored", state: "open" } },
  ] as const;

  async function deleteFirstView(screen: Screen) {
    await openMenu(screen);
    await choose("Review queue");
    await openMenu(screen);
    await choose("Delete view");
  }

  function undoToast() {
    const toast = toastAdd.mock.calls.at(-1)?.[0];
    expect(toast?.title).toBe("Deleted Review queue");
    expect(toast?.actionProps?.children).toBe("Undo");
    return () => act(() => toast.actionProps.onClick());
  }

  it("puts a deleted view back in its place when the delete is undone", async () => {
    using fixture = setup();
    const { menu } = fixture;
    localStorage.setItem(PULL_REQUEST_SAVED_VIEWS_KEY, JSON.stringify(twoViews));
    await using screen = await render(menu({ involvement: "all", state: "merged" }));
    await deleteFirstView(screen);
    expect(storedViews()).toEqual([twoViews[1]]);
    const undo = undoToast();
    await undo();
    expect(storedViews()).toEqual(twoViews);
    expect(viewsButton(screen).getAttribute("aria-label")).toBe("Review queue (modified)");
  });

  it("keeps only the other view when a delete is not undone", async () => {
    using fixture = setup();
    const { menu } = fixture;
    localStorage.setItem(PULL_REQUEST_SAVED_VIEWS_KEY, JSON.stringify(twoViews));
    await using screen = await render(menu());
    await deleteFirstView(screen);
    undoToast();
    expect(storedViews()).toEqual([twoViews[1]]);
  });

  it("does not undo a delete once a view with the same name was saved", async () => {
    using fixture = setup();
    const { menu } = fixture;
    localStorage.setItem(PULL_REQUEST_SAVED_VIEWS_KEY, JSON.stringify(twoViews));
    await using screen = await render(menu());
    await deleteFirstView(screen);
    const undo = undoToast();
    await openMenu(screen);
    await choose("Save current view…");
    await nameView("review queue");
    await submit();
    const afterSave = storedViews();
    expect(afterSave.map((view) => view.name)).toEqual(["My PRs", "review queue"]);
    await undo();
    expect(storedViews()).toEqual(afterSave);
  });

  it("offers no Undo when the delete could not be written", async () => {
    using fixture = setup();
    const { menu } = fixture;
    localStorage.setItem(PULL_REQUEST_SAVED_VIEWS_KEY, JSON.stringify(twoViews));
    await using screen = await render(menu());
    await openMenu(screen);
    await choose("Review queue");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    await openMenu(screen);
    await choose("Delete view");
    expect(toastAdd).toHaveBeenCalledOnce();
    expect(toastAdd.mock.calls[0]?.[0]).toMatchObject({
      type: "error",
      title: "Could not save PR views",
    });
    expect(toastAdd.mock.calls[0]?.[0].actionProps).toBeUndefined();
  });

  async function updateFirstView(screen: Screen, fixture: ReturnType<typeof setup>) {
    await openMenu(screen);
    await choose("Review queue");
    await screen.rerender(fixture.menu({ ...reviewing, checks: "passing" }));
    await openMenu(screen);
    await choose("Update saved view");
  }

  function updateUndoToast() {
    const toast = toastAdd.mock.calls.at(-1)?.[0];
    expect(toast?.title).toBe("Updated Review queue");
    expect(toast?.actionProps?.children).toBe("Undo");
    return () => act(() => toast.actionProps.onClick());
  }

  it("offers Undo after updating a saved view", async () => {
    using fixture = setup();
    localStorage.setItem(PULL_REQUEST_SAVED_VIEWS_KEY, JSON.stringify(twoViews));
    await using screen = await render(fixture.menu());
    await updateFirstView(screen, fixture);
    expect(storedViews()[0]?.preferences.checks).toBe("passing");
    updateUndoToast();
  });

  it("puts a view's earlier filters back when its update is undone", async () => {
    using fixture = setup();
    localStorage.setItem(PULL_REQUEST_SAVED_VIEWS_KEY, JSON.stringify(twoViews));
    await using screen = await render(fixture.menu());
    await updateFirstView(screen, fixture);
    const undo = updateUndoToast();
    await undo();
    expect(storedViews()).toEqual(twoViews);
    expect(viewsButton(screen).getAttribute("aria-label")).toBe("Review queue (modified)");
  });

  it("does not bring a view back when its update is undone after a delete", async () => {
    using fixture = setup();
    localStorage.setItem(PULL_REQUEST_SAVED_VIEWS_KEY, JSON.stringify(twoViews));
    await using screen = await render(fixture.menu());
    await updateFirstView(screen, fixture);
    const undo = updateUndoToast();
    await openMenu(screen);
    await choose("Delete view");
    await undo();
    expect(storedViews()).toEqual([twoViews[1]]);
  });

  it("does not undo an update once the view was updated again", async () => {
    using fixture = setup();
    localStorage.setItem(PULL_REQUEST_SAVED_VIEWS_KEY, JSON.stringify(twoViews));
    await using screen = await render(fixture.menu());
    await updateFirstView(screen, fixture);
    const undo = updateUndoToast();
    await screen.rerender(fixture.menu({ ...reviewing, checks: "failing" }));
    await openMenu(screen);
    await choose("Update saved view");
    const afterSecondUpdate = storedViews();
    expect(afterSecondUpdate[0]?.preferences.checks).toBe("failing");
    await undo();
    expect(storedViews()).toEqual(afterSecondUpdate);
  });

  it("offers no Undo when the update could not be written", async () => {
    using fixture = setup();
    localStorage.setItem(PULL_REQUEST_SAVED_VIEWS_KEY, JSON.stringify(twoViews));
    await using screen = await render(fixture.menu());
    await openMenu(screen);
    await choose("Review queue");
    await screen.rerender(fixture.menu({ ...reviewing, checks: "passing" }));
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    await openMenu(screen);
    await choose("Update saved view");
    expect(toastAdd).toHaveBeenCalledOnce();
    expect(toastAdd.mock.calls[0]?.[0]).toMatchObject({
      type: "error",
      title: "Could not save PR views",
    });
    expect(toastAdd.mock.calls.some(([toast]) => toast.title === "Updated Review queue")).toBe(
      false,
    );
  });

  it("lays a right-to-left view name out right to left in the trigger and item tooltips", async () => {
    using fixture = setup();
    const { menu } = fixture;
    const name = "مراجعات الفريق المفتوحة (الأسبوع 2)";
    localStorage.setItem(
      PULL_REQUEST_SAVED_VIEWS_KEY,
      JSON.stringify([{ id: "team", name, preferences: reviewing }]),
    );
    const tooltipDirection = () =>
      vi.waitFor(() => {
        const label = [...document.querySelectorAll<HTMLElement>("[data-slot='tooltip-popup'] *")]
          .filter((element) => element.textContent === name)
          .at(-1);
        expect(label).toBeDefined();
        return label!.closest("[dir]")?.getAttribute("dir");
      });
    await using screen = await render(menu(reviewing));
    await openMenu(screen);
    await page.getByRole("menuitem", { name }).hover();
    expect(await tooltipDirection()).toBe("rtl");
    await choose(name);
    await page.getByRole("button", { name }).hover();
    expect(await tooltipDirection()).toBe("rtl");
  });
});

import appCss from "~/index.css?inline";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";

const workflowStatuses = ["Backlog", "In Progress", "In Review", "Done", "Won't Do"];
const versionList = [
  { id: "v1", name: "2024.1", released: true, archived: false, releaseDate: null },
  { id: "v2", name: "2025.6", released: false, archived: false, releaseDate: null },
  { id: "v3", name: "2025.7-hotfix", released: false, archived: false, releaseDate: null },
  { id: "v4", name: "2026.2", released: false, archived: false, releaseDate: "2027-02-01" },
  { id: "v5", name: "2023.9", released: true, archived: false, releaseDate: "2023-09-01" },
  { id: "v6", name: "2025.12", released: false, archived: false, releaseDate: "2027-01-10" },
];
vi.mock("./state", () => ({
  workEnvironment: {
    types: () => null,
    versions: () => "versions",
    workflows: () => "workflows",
  },
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: () => ({
    statuses: new Map([["source", workflowStatuses.map((name) => ({ id: name, name }))]]),
  }),
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (query: unknown) => ({
    data: query === "versions" ? { versions: versionList } : null,
    error: null,
    refresh: () => undefined,
  }),
}));

import type { EnvironmentId } from "@t3tools/contracts";
import type { WorkSourceId } from "@t3tools/contracts/fd/work-management";

import { type WorkFilterOffers, WorkFilterMenu, type WorkListFilters } from "./WorkFilterMenu";

const appStyles = () => {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  return { [Symbol.dispose]: () => style.remove() };
};

// Enough types that the menu scrolls.
const typeNames = Array.from(
  { length: 30 },
  (_, index) => `Type ${String(index).padStart(2, "0")}`,
);
const filters: WorkListFilters = {
  assignee: null,
  types: ["Type 29"],
  statusNames: [],
  fixVersions: [],
  labels: [],
};
const offers = (overrides: Partial<WorkFilterOffers>): WorkFilterOffers => ({
  me: true,
  assignee: true,
  people: null,
  types: typeNames,
  typeSources: null,
  counts: null,
  listedStatuses: null,
  statuses: null,
  versions: null,
  ...overrides,
});

it("keeps the Type section and the scroll position while the list reloads", async () => {
  using _styles = appStyles();
  const loaded = offers({
    counts: { types: new Map([["Type 29", 2]]), statuses: new Map() },
  });
  await using screen = await render(
    <WorkFilterMenu filters={filters} offers={loaded} onChange={() => undefined} />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Filter" }));
  const typeSection = page.getByRole("region", { name: "Type" });
  await expect.element(typeSection).toBeVisible();
  const scroller = typeSection.element().parentElement!;
  expect(scroller.scrollHeight).toBeGreaterThan(scroller.clientHeight);
  scroller.scrollTop = scroller.scrollHeight;
  const scrolled = scroller.scrollTop;
  expect(scrolled).toBeGreaterThan(0);

  // Reloading, the list has no items yet: only the applied type is known from it.
  await screen.rerender(
    <WorkFilterMenu
      filters={filters}
      offers={offers({ types: ["Type 29"] })}
      onChange={() => undefined}
    />,
  );
  await expect.element(typeSection).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Type 00" })).toBeInTheDocument();
  expect(typeSection.element().parentElement).toBe(scroller);
  expect(scroller.scrollTop).toBe(scrolled);
});

/** Sets the window's size for one test, restoring it on dispose. */
const windowSize = async (width: number, height: number) => {
  const before = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(width, height);
  return { [Symbol.asyncDispose]: () => page.viewport(before.width, before.height) };
};

const settledPopup = async () => {
  const popup = document.querySelector<HTMLElement>('[data-slot="popover-popup"]')!;
  await expect.poll(() => popup.hasAttribute("data-starting-style")).toBe(false);
  await Promise.all(document.getAnimations().map((animation) => animation.finished));
  return popup;
};

it("lets the list grow to the window's height, with no fixed cap", async () => {
  using _styles = appStyles();
  await using _window = await windowSize(1280, 1400);
  await using screen = await render(
    <WorkFilterMenu filters={filters} offers={offers({})} onChange={() => undefined} />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Filter" }));
  const typeSection = page.getByRole("region", { name: "Type" });
  await expect.element(typeSection).toBeVisible();
  await settledPopup();
  const scroller = typeSection.element().parentElement!;
  const positioner = document.querySelector<HTMLElement>('[data-slot="popover-positioner"]')!;
  const available = parseFloat(positioner.style.getPropertyValue("--available-height"));
  expect(available).toBeGreaterThan(1000);
  expect(parseFloat(getComputedStyle(scroller).maxHeight)).toBe(available - 64);
  // Thirty types fit a tall window, so the list shows them without a scroll bar of its own.
  expect(scroller.scrollHeight).toBeLessThanOrEqual(scroller.clientHeight);
});

it("opens beside the button, leaving the rows under the toolbar in view", async () => {
  using _styles = appStyles();
  await using _window = await windowSize(1280, 900);
  await using screen = await render(
    <div className="flex w-[1000px] justify-end pt-16">
      <WorkFilterMenu
        filters={filters}
        offers={offers({ types: typeNames.slice(0, 5) })}
        onChange={() => undefined}
      />
    </div>,
  );
  const trigger = screen.getByRole("button", { name: "Filter" });
  await userEvent.click(trigger);
  await expect.element(page.getByRole("region", { name: "Type" })).toBeVisible();
  const popup = (await settledPopup()).getBoundingClientRect();
  const button = trigger.element().getBoundingClientRect();
  expect(popup.right).toBeLessThanOrEqual(button.left);
  expect(Math.abs(popup.top - button.top)).toBeLessThanOrEqual(1);
});

const environmentId = "env-a" as EnvironmentId;
const sourceIds = ["source" as WorkSourceId];
const jiraOffers = offers({
  types: [],
  listedStatuses: ["In Review"],
  statuses: { environmentId, sourceIds, supported: true },
  versions: { environmentId, sourceIds },
});
const noFilters: WorkListFilters = { ...filters, types: [] };
const findField = () => page.getByRole("textbox", { name: "Find a filter" });

it("narrows the menu to the version typed, with no status rows", async () => {
  const onChange = vi.fn();
  await using screen = await render(
    <WorkFilterMenu filters={noFilters} offers={jiraOffers} onChange={onChange} />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Filter" }));
  await userEvent.fill(findField(), "7-ho");
  await expect.element(page.getByRole("button", { name: "2025.7-hotfix" })).toBeVisible();
  expect(page.getByRole("region", { name: "Status" }).elements()).toHaveLength(0);
  expect(page.getByRole("region", { name: "Assignee" }).elements()).toHaveLength(0);
  expect(page.getByRole("region", { name: "Labels" }).elements()).toHaveLength(0);
  expect(page.getByRole("button", { name: "2025.6" }).elements()).toHaveLength(0);

  // A released version is found without opening its fold, and Enter picks the first row.
  await userEvent.fill(findField(), "2024");
  await expect.element(page.getByRole("button", { name: "2024.1" })).toBeVisible();
  await userEvent.keyboard("{Enter}");
  expect(onChange).toHaveBeenLastCalledWith({ ...noFilters, fixVersions: ["2024.1"] });
});

it("lists selected versions first, then dated ones with their date, then undated, released folded", async () => {
  await using screen = await render(
    <WorkFilterMenu
      filters={{ ...noFilters, fixVersions: ["2025.7-hotfix", "2024.1"] }}
      offers={jiraOffers}
      onChange={() => undefined}
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Filter" }));
  const section = page.getByRole("region", { name: "Fix version" });
  await expect.element(section.getByRole("button", { name: "2025.6" })).toBeVisible();
  const rows = section.getByRole("button").elements();
  expect(rows.map((row) => row.textContent)).toEqual([
    "2025.7-hotfix",
    "2024.1",
    "2025.12 2027-01-10",
    "2026.2 2027-02-01",
    "2025.6",
    "Released (1)",
  ]);
  expect(section.getByRole("button", { name: "2023.9 2023-09-01" }).elements()).toHaveLength(0);

  // Finding reaches a folded released version.
  await userEvent.fill(findField(), "2023");
  await expect.element(section.getByRole("button", { name: "2023.9 2023-09-01" })).toBeVisible();
});

it("picks the row the arrow keys reach from the find field", async () => {
  const onChange = vi.fn();
  await using screen = await render(
    <WorkFilterMenu filters={noFilters} offers={jiraOffers} onChange={onChange} />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Filter" }));
  await userEvent.fill(findField(), "in ");
  await expect.element(page.getByRole("button", { name: "In Review" })).toBeVisible();
  // In Review is listed first, as the result carries it; In Progress follows.
  await userEvent.keyboard("{ArrowDown}{ArrowDown}{Enter}");
  expect(onChange).toHaveBeenLastCalledWith({ ...noFilters, statusNames: ["In Progress"] });
  await expect.element(findField()).toHaveFocus();
});

it("moves and picks from the highlighted row after a pick reorders the list", async () => {
  const onChange = vi.fn();
  function Stateful() {
    const [current, setCurrent] = useState(noFilters);
    return (
      <WorkFilterMenu
        filters={current}
        offers={jiraOffers}
        onChange={(next) => {
          onChange(next);
          setCurrent(next);
        }}
      />
    );
  }
  await using screen = await render(<Stateful />);
  await userEvent.click(screen.getByRole("button", { name: "Filter" }));
  await userEvent.fill(findField(), "in");
  await expect.element(page.getByRole("button", { name: "In Review" })).toBeVisible();
  await userEvent.keyboard("{ArrowDown}{ArrowDown}{Enter}");
  expect(onChange).toHaveBeenLastCalledWith({ ...noFilters, statusNames: ["In Progress"] });
  // Applied, In Progress moves above In Review and stays the highlighted row.
  await expect
    .element(page.getByRole("button", { name: "In Progress" }))
    .toHaveAttribute("aria-pressed", "true");
  const status = page.getByRole("region", { name: "Status" });
  expect(
    status
      .getByRole("button")
      .elements()
      .map((row) => row.textContent),
  ).toEqual(["In Progress", "In Review"]);
  expect(page.getByRole("button", { name: "In Progress" }).element()).toHaveAttribute(
    "data-active",
  );
  await userEvent.keyboard("{Enter}");
  expect(onChange).toHaveBeenLastCalledWith({ ...noFilters, statusNames: [] });
  await userEvent.keyboard("{ArrowDown}{Enter}");
  expect(onChange).toHaveBeenLastCalledWith({ ...noFilters, statusNames: ["In Review"] });
});

it("folds the statuses the result does not carry under All statuses", async () => {
  await using screen = await render(
    <WorkFilterMenu
      filters={{ ...noFilters, statusNames: ["Done"] }}
      offers={jiraOffers}
      onChange={() => undefined}
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Filter" }));
  const status = page.getByRole("region", { name: "Status" });
  await expect.element(status.getByRole("button", { name: "In Review" })).toBeVisible();
  await expect.element(status.getByRole("button", { name: "Done" })).toBeVisible();
  expect(status.getByRole("button", { name: "Backlog" }).elements()).toHaveLength(0);
  expect(status.getByRole("button", { name: "In Progress" }).elements()).toHaveLength(0);
  const fold = status.getByRole("button", { name: "All statuses (3)" });
  await expect.element(fold).toHaveAttribute("aria-expanded", "false");
  await userEvent.click(fold);
  await expect.element(status.getByRole("button", { name: "Backlog" })).toBeVisible();
  await expect.element(status.getByRole("button", { name: "Won't Do" })).toBeVisible();
});

it("clears the find field on Escape and keeps the menu open, then closes on the next", async () => {
  // The page goes back on an Escape no control consumed; neither of these may reach it.
  const reachedPage: Array<KeyboardEvent> = [];
  const onPageKey = (event: KeyboardEvent) => {
    if (event.key === "Escape" && !event.defaultPrevented) reachedPage.push(event);
  };
  window.addEventListener("keydown", onPageKey);
  using _listener = { [Symbol.dispose]: () => window.removeEventListener("keydown", onPageKey) };
  await using screen = await render(
    <WorkFilterMenu filters={noFilters} offers={jiraOffers} onChange={() => undefined} />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Filter" }));
  await userEvent.fill(findField(), "2025");
  await userEvent.keyboard("{Escape}");
  await expect.element(findField()).toHaveValue("");
  await expect.element(findField()).toBeVisible();
  await expect.element(page.getByRole("region", { name: "Status" })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(findField()).not.toBeInTheDocument();
  expect(reachedPage).toHaveLength(0);
});

it("names only the sections the menu has in the find field", async () => {
  const markdownOffers = offers({ types: null });
  await using screen = await render(
    <WorkFilterMenu filters={noFilters} offers={markdownOffers} onChange={() => undefined} />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Filter" }));
  await expect.element(findField()).toHaveAttribute("placeholder", "Find a label…");

  await screen.rerender(
    <WorkFilterMenu
      filters={noFilters}
      offers={{ ...jiraOffers, types: ["Bug"] }}
      onChange={() => undefined}
    />,
  );
  await expect
    .element(findField())
    .toHaveAttribute("placeholder", "Find a status, type or version…");
});

it("says nothing matches the typed text, and Escape clears it", async () => {
  using _styles = appStyles();
  await using screen = await render(
    <WorkFilterMenu filters={noFilters} offers={jiraOffers} onChange={() => undefined} />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Filter" }));
  const empty = page.getByText("Nothing matches “zzqx”");

  await userEvent.fill(findField(), "2025");
  await expect.element(page.getByRole("button", { name: "2025.6" })).toBeVisible();
  expect(
    page
      .getByText(/Nothing matches/)
      .elements()
      .every((el) => !el.checkVisibility()),
  ).toBe(true);

  await userEvent.fill(findField(), "zzqx");
  await expect.element(empty).toBeVisible();
  expect(
    page
      .getByRole("button")
      .elements()
      .filter((el) => el.hasAttribute("data-filter-option")),
  ).toHaveLength(0);

  await userEvent.keyboard("{Escape}");
  await expect.element(findField()).toHaveValue("");
  await expect.element(empty).not.toBeInTheDocument();
});

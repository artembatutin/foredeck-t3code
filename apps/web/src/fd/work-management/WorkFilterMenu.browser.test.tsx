import appCss from "~/index.css?inline";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";

vi.mock("./state", () => ({ workEnvironment: { types: () => null } }));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({ data: null, error: null, refresh: () => undefined }),
}));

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

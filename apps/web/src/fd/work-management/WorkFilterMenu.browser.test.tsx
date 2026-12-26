import appCss from "~/index.css?inline";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";

const versionList = [
  { id: "v1", name: "2024.1", released: true, archived: false, releaseDate: null },
  { id: "v2", name: "2025.6", released: false, archived: false, releaseDate: null },
  { id: "v3", name: "2025.7-hotfix", released: false, archived: false, releaseDate: null },
  { id: "v4", name: "2026.2", released: false, archived: false, releaseDate: "2027-02-01" },
  { id: "v5", name: "2023.9", released: true, archived: false, releaseDate: "2023-09-01" },
  { id: "v6", name: "2025.12", released: false, archived: false, releaseDate: "2027-01-10" },
];
const peopleList = [
  { id: "acc-ada", label: "Ada Lovelace" },
  { id: "acc-alan", label: "Alan Turing" },
];
vi.mock("./state", () => ({
  workEnvironment: {
    types: () => null,
    versions: () => "versions",
    people: ({ input }: { input: { query: string } }) => `people:${input.query}`,
  },
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (query: unknown) => ({
    data:
      query === "versions"
        ? { versions: versionList }
        : typeof query === "string" && query.startsWith("people:")
          ? {
              people: peopleList.filter((person) =>
                person.label.toLowerCase().includes(query.slice("people:".length).toLowerCase()),
              ),
            }
          : null,
    error: null,
    refresh: () => undefined,
  }),
}));

import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WorkSourceId } from "@t3tools/contracts/fd/work-management";

import {
  type WorkFilterMenuView,
  type WorkFilterOffers,
  WorkFilterChips,
  WorkFilterMenu,
  type WorkListFilters,
} from "./WorkFilterMenu";

const appStyles = () => {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  return { [Symbol.dispose]: () => style.remove() };
};

/** The menu and its chips as the Work page wires them: both share the filters and the open level. */
function Harness({
  initial,
  offers,
  onChange,
}: {
  initial: WorkListFilters;
  offers: WorkFilterOffers;
  onChange?: (next: WorkListFilters) => void;
}) {
  const [filters, setFilters] = useState(initial);
  const [view, setView] = useState<WorkFilterMenuView>(null);
  const change = (next: WorkListFilters) => {
    onChange?.(next);
    setFilters(next);
  };
  return (
    <div className="flex flex-col items-end gap-2">
      <WorkFilterMenu
        filters={filters}
        offers={offers}
        onChange={change}
        view={view}
        onViewChange={setView}
      />
      <WorkFilterChips
        filters={filters}
        statusMarks={offers.statusMarks}
        onChange={change}
        onOpen={(field) => setView({ field })}
        onClear={null}
      />
    </div>
  );
}

// Enough types that the Type field scrolls.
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
  listedLabels: null,
  statuses: false,
  versions: null,
  ...overrides,
});

const environmentId = "env-a" as EnvironmentId;
const sourceIds = ["source" as WorkSourceId];
const jiraOffers = offers({
  types: ["Bug", "Story"],
  people: { environmentId, sourceId: sourceIds[0]! },
  listedStatuses: ["In Review", "Backlog", "In Progress"],
  statuses: true,
  versions: { environmentId, sourceIds },
});
const noFilters: WorkListFilters = { ...filters, types: [] };
const findField = () => page.getByRole("textbox", { name: "Find a filter" });
// The button's name ends with how many fields are applied, once any is.
const menuButton = () => page.getByRole("button", { name: /^Filters\s*\d*$/ });
const openMenu = () => userEvent.click(menuButton());
const fieldTitles = {
  assignee: "Assignee",
  type: "Type",
  status: "Status",
  version: "Fix version",
  labels: "Labels",
} as const;
/** The fields listed together at the first level, by title; none inside a field. */
const fieldRows = () =>
  [...document.querySelectorAll<HTMLElement>("section[aria-label] > h3")].map(
    (row) => row.textContent,
  );
const valueRows = () =>
  [...document.querySelectorAll<HTMLElement>("button[aria-pressed]")].map((row) => row.textContent);
const sectionValues = (title: string) =>
  [
    ...document.querySelectorAll<HTMLElement>(
      `section[aria-label="${title}"] button[data-filter-option]`,
    ),
  ].map((row) => row.textContent);
const moreRow = (title: string) =>
  page.getByRole("region", { name: title }).getByRole("button", { name: "More…" });
const openField = async (name: keyof typeof fieldTitles) => {
  await openMenu();
  const title = page.getByRole("region", { name: fieldTitles[name] }).getByRole("heading");
  await userEvent.click(title.getByRole("button"));
  await expect.element(page.getByRole("button", { name: "Back to filters" })).toBeVisible();
};

it("opens on every offered field with its values, the applied ones checked", async () => {
  await using _screen = await render(
    <Harness
      initial={{ ...noFilters, assignee: { kind: "me" }, statusNames: ["Backlog", "In Review"] }}
      offers={jiraOffers}
    />,
  );
  await openMenu();
  await expect.element(findField()).toBeVisible();
  await expect.element(page.getByRole("button", { name: "2025.6" })).toBeVisible();
  expect(fieldRows()).toEqual(["Assignee", "Type", "Status", "Fix version", "Labels"]);
  // People are found under Assignee's "More…"; released versions under Fix version's.
  expect(sectionValues("Assignee")).toEqual(["Me", "Unassigned", "More…"]);
  expect(sectionValues("Type")).toEqual(["Bug", "Story"]);
  expect(sectionValues("Status")).toEqual(["Backlog", "In Review", "In Progress"]);
  expect(sectionValues("Fix version")).toEqual([
    "2025.12 2027-01-10",
    "2026.2 2027-02-01",
    "2025.6",
    "2025.7-hotfix",
    "More…",
  ]);
  const pressed = [...document.querySelectorAll("button[aria-pressed=true]")];
  expect(pressed.map((row) => row.textContent)).toEqual(["Me", "Backlog", "In Review"]);
  expect(page.getByRole("textbox").elements()).toHaveLength(1);
});

it("applies a value from the first level in one click, and stays open for the next", async () => {
  const onChange = vi.fn();
  await using _screen = await render(
    <Harness initial={noFilters} offers={jiraOffers} onChange={onChange} />,
  );
  await openMenu();
  const status = page.getByRole("region", { name: "Status" });
  await userEvent.click(status.getByRole("button", { name: "In Review" }));
  expect(onChange).toHaveBeenLastCalledWith({ ...noFilters, statusNames: ["In Review"] });
  await expect
    .element(status.getByRole("button", { name: "In Review" }))
    .toHaveAttribute("aria-pressed", "true");
  // The menu stays open at the first level, and the pick moved no row.
  await expect.element(findField()).toBeVisible();
  expect(sectionValues("Status")).toEqual(["Backlog", "In Progress", "In Review"]);

  await userEvent.click(
    page.getByRole("region", { name: "Type" }).getByRole("button", { name: "Bug" }),
  );
  expect(onChange).toHaveBeenLastCalledWith({
    ...noFilters,
    types: ["Bug"],
    statusNames: ["In Review"],
  });
  await expect.element(findField()).toBeVisible();
  expect(onChange).toHaveBeenCalledTimes(2);

  // Picking an applied value again removes it, still in one click.
  await userEvent.click(status.getByRole("button", { name: "In Review" }));
  expect(onChange).toHaveBeenLastCalledWith({ ...noFilters, types: ["Bug"] });
  await expect.element(findField()).toBeVisible();
});

it("keeps the first level's rows in place when the reload after a pick brings new values", async () => {
  const labelOffers = (listedLabels: ReadonlyArray<string>) =>
    offers({ me: false, assignee: false, types: null, listedLabels });
  const onChange = vi.fn();
  await using screen = await render(
    <Harness
      initial={noFilters}
      offers={labelOffers(["alpha", "bravo", "charlie", "delta", "echo", "foxtrot"])}
      onChange={onChange}
    />,
  );
  await openMenu();
  const labels = page.getByRole("region", { name: "Labels" });
  await userEvent.click(labels.getByRole("button", { name: "delta" }));
  expect(onChange).toHaveBeenLastCalledWith({ ...noFilters, labels: ["delta"] });

  // The narrowed list reads further and carries a label that sorts first: it waits under More….
  await screen.rerender(
    <Harness
      initial={noFilters}
      offers={labelOffers(["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "aardvark"])}
      onChange={onChange}
    />,
  );
  await expect.element(moreRow("Labels")).toBeVisible();
  expect(sectionValues("Labels")).toEqual([
    "alpha",
    "bravo",
    "charlie",
    "delta",
    "echo",
    "foxtrot",
    "More…",
  ]);
  await userEvent.click(labels.getByRole("button", { name: "foxtrot" }));
  expect(onChange).toHaveBeenLastCalledWith({ ...noFilters, labels: ["delta", "foxtrot"] });

  // Opened again, the menu orders by what is known now.
  await userEvent.keyboard("{Escape}");
  await expect.element(findField()).not.toBeInTheDocument();
  await openMenu();
  await expect.element(moreRow("Labels")).toBeVisible();
  expect(sectionValues("Labels")).toEqual([
    "delta",
    "foxtrot",
    "aardvark",
    "alpha",
    "bravo",
    "charlie",
    "More…",
  ]);
});

it("shows a long field's six most held values, then More… opens its whole list", async () => {
  const counts = new Map(typeNames.map((name, index) => [name, index]));
  const onChange = vi.fn();
  await using _screen = await render(
    <Harness
      initial={noFilters}
      offers={offers({
        counts: { types: counts, statuses: new Map(), labels: new Map() },
      })}
      onChange={onChange}
    />,
  );
  await openMenu();
  await expect.element(moreRow("Type")).toBeVisible();
  expect(sectionValues("Type")).toEqual([
    "Type 2929",
    "Type 2828",
    "Type 2727",
    "Type 2626",
    "Type 2525",
    "Type 2424",
    "More…",
  ]);
  await userEvent.click(moreRow("Type"));
  await expect.element(page.getByRole("heading", { name: "Type" })).toBeVisible();
  await expect.element(findField()).toHaveFocus();
  await expect.element(findField()).toHaveAttribute("placeholder", "Find a type…");
  expect(valueRows()).toHaveLength(30);
  await userEvent.click(page.getByRole("button", { name: "Type 033" }));
  expect(onChange).toHaveBeenLastCalledWith({ ...noFilters, types: ["Type 03"] });

  // Back at the first level, the value applied from the whole list stays in view.
  await userEvent.click(page.getByRole("button", { name: "Back to filters" }));
  await expect.element(moreRow("Type")).toBeVisible();
  expect(sectionValues("Type")).toEqual([
    "Type 2929",
    "Type 2828",
    "Type 2727",
    "Type 2626",
    "Type 2525",
    "Type 2424",
    "Type 033",
    "More…",
  ]);
});

it("offers only the fields the shown sources filter by", async () => {
  await using _screen = await render(
    <Harness initial={noFilters} offers={offers({ types: null, assignee: false })} />,
  );
  await openMenu();
  await expect.element(findField()).toBeVisible();
  expect(fieldRows()).toEqual(["Assignee", "Labels"]);
});

it("finds a person at the first level under Assignee, and choosing them applies the filter", async () => {
  const onChange = vi.fn();
  await using _screen = await render(
    <Harness initial={noFilters} offers={jiraOffers} onChange={onChange} />,
  );
  await openMenu();
  await userEvent.fill(findField(), "ada");
  const assignee = page.getByRole("region", { name: "Assignee" });
  await expect.element(assignee.getByRole("button", { name: "Ada Lovelace" })).toBeVisible();
  expect(assignee.getByRole("button", { name: "Alan Turing" }).elements()).toHaveLength(0);
  expect(page.getByRole("button", { name: "More…" }).elements()).toHaveLength(0);
  await userEvent.click(assignee.getByRole("button", { name: "Ada Lovelace" }));
  expect(onChange).toHaveBeenLastCalledWith({
    ...noFilters,
    assignee: { kind: "person", id: "acc-ada", label: "Ada Lovelace" },
  });
  await expect
    .element(page.getByRole("button", { name: "Assignee: Ada Lovelace", exact: true }))
    .toBeVisible();
  // The menu stays open on the choice.
  await expect.element(findField()).toBeVisible();
});

it("searches people inside Assignee with the one find field, the applied one first", async () => {
  const onChange = vi.fn();
  await using _screen = await render(
    <Harness
      initial={{ ...noFilters, assignee: { kind: "unassigned" } }}
      offers={jiraOffers}
      onChange={onChange}
    />,
  );
  await openField("assignee");
  await expect.element(findField()).toHaveAttribute("placeholder", "Find a person…");
  await expect.element(page.getByRole("button", { name: "Unassigned" })).toBeVisible();
  expect(valueRows()).toEqual(["Unassigned", "Me"]);
  await userEvent.fill(findField(), "tur");
  await expect.element(page.getByRole("button", { name: "Alan Turing" })).toBeVisible();
  await userEvent.keyboard("{ArrowDown}{Enter}");
  expect(onChange).toHaveBeenLastCalledWith({
    ...noFilters,
    assignee: { kind: "person", id: "acc-alan", label: "Alan Turing" },
  });
});

it("opens the menu on Status from its chip, with the applied statuses first", async () => {
  await using _screen = await render(
    <Harness
      initial={{ ...noFilters, statusNames: ["In Progress", "Done"] }}
      offers={{
        ...jiraOffers,
        counts: {
          types: new Map(),
          statuses: new Map([
            ["In Review", 2],
            ["Backlog", 1],
            ["In Progress", 3],
          ]),
          labels: new Map(),
        },
      }}
    />,
  );
  const chip = page.getByRole("button", { name: "Status: 2 statuses", exact: true });
  // A chevron shows the chip opens its field.
  expect(chip.element().querySelector("svg")).not.toBeNull();
  await userEvent.click(chip);
  await expect.element(page.getByRole("heading", { name: "Status" })).toBeVisible();
  await expect.element(findField()).toHaveFocus();
  expect(fieldRows()).toEqual([]);
  const status = page.getByRole("region", { name: "Status" });
  expect(
    status
      .getByRole("button")
      .elements()
      .map((row) => [row.firstElementChild?.textContent, row.getAttribute("aria-pressed")]),
  ).toEqual([
    ["In Progress", "true"],
    ["Done", "true"],
    ["Backlog", "false"],
    ["In Review", "false"],
  ]);
  // Only the Status field is shown: nothing of the other fields.
  expect(page.getByRole("region", { name: "Type" }).elements()).toHaveLength(0);
});

it("offers no status that no listed item has, and keeps one once seen", async () => {
  await using screen = await render(<Harness initial={noFilters} offers={jiraOffers} />);
  await openField("status");
  await expect.element(page.getByRole("button", { name: "Backlog" })).toBeVisible();
  expect(valueRows()).toEqual(["Backlog", "In Progress", "In Review"]);
  expect(page.getByRole("button", { name: /All statuses/ }).elements()).toHaveLength(0);

  // Narrowed by another filter, the list carries one status: those seen before stay offered.
  await screen.rerender(
    <Harness initial={noFilters} offers={{ ...jiraOffers, listedStatuses: ["Done"] }} />,
  );
  await expect.element(page.getByRole("button", { name: "Done" })).toBeVisible();
  expect(valueRows()).toEqual(["Backlog", "Done", "In Progress", "In Review"]);
});

it("lists statuses in the board's column order, at the first level and in the whole list", async () => {
  const offers = { ...jiraOffers, statusOrder: ["In Review", "Backlog", "In Progress"] };
  await using _screen = await render(<Harness initial={noFilters} offers={offers} />);
  await openMenu();
  expect(sectionValues("Status")).toEqual(["In Review", "Backlog", "In Progress"]);
  await userEvent.keyboard("{Escape}");
  await openField("status");
  await expect.element(page.getByRole("button", { name: "Backlog" })).toBeVisible();
  expect(valueRows()).toEqual(["In Review", "Backlog", "In Progress"]);
});

it("draws each status's mark beside it, in the menu and on its chip", async () => {
  const statusMarks = new Map([
    ["Backlog", "draft"],
    ["In Progress", "progress-1/4"],
    ["In Review", "review"],
  ] as const);
  await using _screen = await render(
    <Harness
      initial={{ ...noFilters, statusNames: ["In Review"] }}
      offers={{ ...jiraOffers, statusMarks }}
    />,
  );
  const markOf = (row: Element) =>
    row.querySelector("[data-status-mark]")?.getAttribute("data-status-mark");
  const chip = page.getByRole("listitem").filter({ hasText: "Status: In Review" });
  expect(chip.elements().map(markOf)).toEqual(["review"]);
  await openField("status");
  await expect.element(page.getByRole("button", { name: "Backlog" })).toBeVisible();
  const rows = [...document.querySelectorAll("button[aria-pressed]")];
  expect(rows.map((row) => [row.textContent, markOf(row)])).toEqual([
    ["In Review", "review"],
    ["Backlog", "draft"],
    ["In Progress", "progress-1/4"],
  ]);
});

it("removes a field's whole filter from its chip's ×", async () => {
  const onChange = vi.fn();
  await using _screen = await render(
    <Harness
      initial={{ ...noFilters, types: ["Bug", "Story"], labels: ["auth"] }}
      offers={jiraOffers}
      onChange={onChange}
    />,
  );
  await userEvent.click(page.getByRole("button", { name: "Remove filter Type: 2 types" }));
  expect(onChange).toHaveBeenLastCalledWith({ ...noFilters, labels: ["auth"] });
  await expect
    .element(page.getByRole("button", { name: "Label: auth", exact: true }))
    .toBeVisible();
});

it("goes back to the fields on Escape inside a field, then closes on the next", async () => {
  // The page goes back on an Escape no control consumed; none of these may reach it.
  const reachedPage: Array<KeyboardEvent> = [];
  const onPageKey = (event: KeyboardEvent) => {
    if (event.key === "Escape" && !event.defaultPrevented) reachedPage.push(event);
  };
  window.addEventListener("keydown", onPageKey);
  using _listener = { [Symbol.dispose]: () => window.removeEventListener("keydown", onPageKey) };
  await using _screen = await render(<Harness initial={noFilters} offers={jiraOffers} />);
  await openField("version");
  await expect.element(page.getByRole("button", { name: "2025.6" })).toBeVisible();
  await expect.element(findField()).toHaveFocus();
  await userEvent.fill(findField(), "2025");
  // The first Escape clears the text, the next goes back a level.
  await userEvent.keyboard("{Escape}");
  await expect.element(findField()).toHaveValue("");
  await expect.element(page.getByRole("button", { name: "2025.6" })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect
    .poll(() => fieldRows())
    .toEqual(["Assignee", "Type", "Status", "Fix version", "Labels"]);
  await expect.element(findField()).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(findField()).not.toBeInTheDocument();
  expect(reachedPage).toHaveLength(0);
});

it("goes back to the fields with Back", async () => {
  await using _screen = await render(<Harness initial={noFilters} offers={jiraOffers} />);
  await openField("type");
  await expect.element(page.getByRole("button", { name: "Bug" })).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Back to filters" }));
  await expect.poll(() => fieldRows()).toHaveLength(5);
  expect(page.getByRole("button", { name: "Back to filters" }).elements()).toHaveLength(0);
});

it("picks a value and opens a field's whole list from the keyboard at the first level", async () => {
  const onChange = vi.fn();
  await using _screen = await render(
    <Harness initial={noFilters} offers={jiraOffers} onChange={onChange} />,
  );
  await openMenu();
  await expect.element(findField()).toHaveFocus();
  await expect.element(moreRow("Assignee")).toBeVisible();
  await userEvent.keyboard("{ArrowDown}{ArrowDown}{Enter}");
  expect(onChange).toHaveBeenLastCalledWith({ ...noFilters, assignee: { kind: "unassigned" } });
  await userEvent.keyboard("{ArrowDown}{Enter}");
  await expect.element(page.getByRole("heading", { name: "Assignee" })).toBeVisible();
  await expect.element(findField()).toHaveAttribute("placeholder", "Find a person…");
});

// A Markdown source filters by nothing but labels, which its items carry.
const markdownOffers = offers({
  me: false,
  assignee: false,
  types: null,
  listedLabels: ["store", "loop-check", "android", "error-states"],
  counts: {
    types: new Map(),
    statuses: new Map(),
    labels: new Map([
      ["store", 1],
      ["loop-check", 4],
      ["android", 2],
      ["error-states", 1],
    ]),
  },
});

it("lists a Markdown source's carried labels with their counts under its one find field", async () => {
  const onChange = vi.fn();
  await using _screen = await render(
    <Harness initial={noFilters} offers={markdownOffers} onChange={onChange} />,
  );
  await openField("labels");
  await expect.element(page.getByRole("button", { name: "android2" })).toBeVisible();
  expect(page.getByRole("textbox").elements()).toHaveLength(1);
  await expect.element(findField()).toHaveAttribute("placeholder", "Find a label…");
  expect(valueRows()).toEqual(["android2", "error-states1", "loop-check4", "store1"]);

  await userEvent.fill(findField(), "loop");
  expect(valueRows()).toEqual(["loop-check4"]);
  await userEvent.keyboard("{Enter}");
  expect(onChange).toHaveBeenLastCalledWith({ ...noFilters, labels: ["loop-check"] });
  // The applied label leads, and picking it again removes it.
  await userEvent.fill(findField(), "");
  expect(valueRows()[0]).toBe("loop-check4");
  await userEvent.click(page.getByRole("button", { name: "loop-check4" }));
  expect(onChange).toHaveBeenLastCalledWith(noFilters);
});

it("offers no row adding a typed label no item carries", async () => {
  const onChange = vi.fn();
  await using _screen = await render(
    <Harness initial={noFilters} offers={markdownOffers} onChange={onChange} />,
  );
  await openField("labels");
  await userEvent.fill(findField(), "andriod");
  await expect.element(page.getByText("Nothing matches “andriod”")).toBeVisible();
  expect(valueRows()).toEqual([]);
  await userEvent.keyboard("{Enter}");
  expect(onChange).not.toHaveBeenCalled();
});

it("finds a carried label at the first level under Labels", async () => {
  await using _screen = await render(<Harness initial={noFilters} offers={markdownOffers} />);
  await openMenu();
  await userEvent.fill(findField(), "store");
  await expect
    .element(page.getByRole("region", { name: "Labels" }).getByRole("button", { name: "store1" }))
    .toBeVisible();
});

it("keeps the Type field and the scroll position while the list reloads", async () => {
  using _styles = appStyles();
  const loaded = offers({
    counts: { types: new Map([["Type 29", 2]]), statuses: new Map(), labels: new Map() },
  });
  await using screen = await render(<Harness initial={filters} offers={loaded} />);
  await openField("type");
  const typeSection = page.getByRole("region", { name: "Type" });
  await expect.element(typeSection).toBeVisible();
  // The applied type leads.
  expect(valueRows()[0]).toBe("Type 292");
  const scroller = typeSection.element().parentElement!;
  expect(scroller.scrollHeight).toBeGreaterThan(scroller.clientHeight);
  scroller.scrollTop = scroller.scrollHeight;
  const scrolled = scroller.scrollTop;
  expect(scrolled).toBeGreaterThan(0);

  // Reloading, the list has no items yet: only the applied type is known from it.
  await screen.rerender(<Harness initial={filters} offers={offers({ types: ["Type 29"] })} />);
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

it("lets a field's values grow to the window's height, with no fixed cap", async () => {
  using _styles = appStyles();
  await using _window = await windowSize(1280, 1400);
  await using _screen = await render(<Harness initial={filters} offers={offers({})} />);
  await openField("type");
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

it("opens under the button from its right end, and the button counts the applied fields", async () => {
  using _styles = appStyles();
  await using _window = await windowSize(1280, 900);
  await using _screen = await render(
    <div className="flex w-[1000px] justify-end pt-16">
      <Harness initial={filters} offers={offers({ types: typeNames.slice(0, 5) })} />
    </div>,
  );
  const trigger = menuButton();
  expect(trigger.element().querySelector("[data-filter-count]")?.textContent).toBe("1");
  await openMenu();
  await expect.element(findField()).toBeVisible();
  const popup = (await settledPopup()).getBoundingClientRect();
  const button = trigger.element().getBoundingClientRect();
  expect(popup.top).toBeGreaterThanOrEqual(button.bottom);
  expect(Math.abs(popup.right - button.right)).toBeLessThanOrEqual(1);
});

it("finds a version at the first level, grouped under its field, and Enter picks it", async () => {
  const onChange = vi.fn();
  await using _screen = await render(
    <Harness initial={noFilters} offers={jiraOffers} onChange={onChange} />,
  );
  await openMenu();
  await userEvent.fill(findField(), "7-ho");
  const versions = page.getByRole("region", { name: "Fix version" });
  await expect.element(versions.getByRole("button", { name: "2025.7-hotfix" })).toBeVisible();
  await expect.element(versions.getByRole("heading", { name: "Fix version" })).toBeVisible();
  expect(page.getByRole("region", { name: "Status" }).elements()).toHaveLength(0);
  expect(page.getByRole("region", { name: "Assignee" }).elements()).toHaveLength(0);
  expect(page.getByRole("button", { name: "2025.6" }).elements()).toHaveLength(0);

  // A released version is found without opening its fold, and Enter picks the first row.
  await userEvent.fill(findField(), "2024");
  await expect.element(page.getByRole("button", { name: "2024.1" })).toBeVisible();
  await userEvent.keyboard("{Enter}");
  expect(onChange).toHaveBeenLastCalledWith({ ...noFilters, fixVersions: ["2024.1"] });
});

it("lists selected versions first, then dated ones with their date, then undated, released folded", async () => {
  await using _screen = await render(
    <Harness
      initial={{ ...noFilters, fixVersions: ["2025.7-hotfix", "2024.1"] }}
      offers={jiraOffers}
    />,
  );
  await userEvent.click(page.getByRole("button", { name: "Fix version: 2 versions", exact: true }));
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

  // Finding inside the field reaches a folded released version.
  await userEvent.fill(findField(), "2023");
  await expect.element(section.getByRole("button", { name: "2023.9 2023-09-01" })).toBeVisible();
});

it("moves and picks from the highlighted row after a pick reorders the list", async () => {
  const onChange = vi.fn();
  await using _screen = await render(
    <Harness initial={noFilters} offers={jiraOffers} onChange={onChange} />,
  );
  await openField("status");
  await userEvent.fill(findField(), "in");
  await expect.element(page.getByRole("button", { name: "In Review" })).toBeVisible();
  await userEvent.keyboard("{ArrowDown}{ArrowDown}{Enter}");
  expect(onChange).toHaveBeenLastCalledWith({ ...noFilters, statusNames: ["In Review"] });
  // Applied, In Review moves above In Progress and stays the highlighted row.
  await expect
    .element(page.getByRole("button", { name: "In Review" }))
    .toHaveAttribute("aria-pressed", "true");
  expect(valueRows()).toEqual(["In Review", "In Progress"]);
  expect(page.getByRole("button", { name: "In Review" }).element()).toHaveAttribute("data-active");
  await userEvent.keyboard("{Enter}");
  expect(onChange).toHaveBeenLastCalledWith({ ...noFilters, statusNames: [] });
  await userEvent.keyboard("{ArrowDown}{Enter}");
  expect(onChange).toHaveBeenLastCalledWith({ ...noFilters, statusNames: ["In Progress"] });
});

it("says nothing matches the typed text, and Escape clears it", async () => {
  using _styles = appStyles();
  await using _screen = await render(<Harness initial={noFilters} offers={jiraOffers} />);
  await openMenu();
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
  await expect.poll(() => fieldRows()).toHaveLength(5);
});

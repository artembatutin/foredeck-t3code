import { expect, it } from "vite-plus/test";

import en from "../../i18n/translations/en.json";

const catalogs = import.meta.glob<Record<string, unknown>>("../../i18n/translations/*.json", {
  eager: true,
  import: "default",
});

// The pickers' own copy, found by its English text so a reworded string's new key is checked too.
const PICKER_COPY = [
  "No matching threads.",
  "No item matches.",
  "Loading items…",
  JSON.stringify(["Create version ", ["version"]]),
  "Loading versions…",
  "Unassign",
  JSON.stringify(["Assignee: ", ["person"]]),
  "No person matches.",
];

const keys = Object.entries(en)
  .filter(([, value]) =>
    PICKER_COPY.includes(typeof value === "string" ? value : JSON.stringify(value)),
  )
  .map(([key, value]) => ({ key, english: JSON.stringify(value) }));

it("finds every picker string in the English catalog", () => {
  expect(new Set(keys.map(({ english }) => english))).toEqual(
    new Set(PICKER_COPY.map((copy) => (copy.startsWith("[") ? copy : JSON.stringify(copy)))),
  );
});

it.each(Object.entries(catalogs).filter(([path]) => !path.endsWith("/en.json")))(
  "translates the picker copy in %s",
  (_path, catalog) => {
    const untranslated = keys.filter(
      ({ key, english }) => JSON.stringify(catalog[key]) === english,
    );
    expect(untranslated.map(({ english }) => english)).toEqual([]);
  },
);

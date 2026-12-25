import { expect, it } from "vite-plus/test";

import { SETTINGS_SEARCH_ITEMS } from "../../components/settings/settingsSearch";
import { projectSettingsTabForHash } from "./tabs";

it("opens a tab for every setting search lists on the Projects page", () => {
  const items = SETTINGS_SEARCH_ITEMS.filter((item) => item.to === "/settings/projects");
  expect(items.length).toBeGreaterThan(0);
  const homeless = items
    .map((item) => ("targetId" in item ? item.targetId : item.id))
    .filter((id) => projectSettingsTabForHash(id) === undefined);
  expect(homeless).toStrictEqual([]);
});

it("reads the section from a location hash, whose sign may be there or not", () => {
  expect(projectSettingsTabForHash("#work-sources")).toBe("work");
  expect(projectSettingsTabForHash("factory-main-check")).toBe("factory");
  expect(projectSettingsTabForHash("")).toBeUndefined();
  expect(projectSettingsTabForHash("toString")).toBeUndefined();
});

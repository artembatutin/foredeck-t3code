import { expect, it } from "vite-plus/test";

import { fontFamilyRefusal } from "./TypographySettings.logic";

it("says a typed font that is not available was not found", () => {
  expect(
    fontFamilyRefusal({
      family: "Fira Code",
      available: false,
      monospace: false,
      requireMonospace: true,
    }),
  ).toBe("not-found");
  expect(
    fontFamilyRefusal({
      family: "Fira Code",
      available: false,
      monospace: false,
      requireMonospace: false,
    }),
  ).toBe("not-found");
});

it("says an available font is not fixed-width where the row requires it", () => {
  expect(
    fontFamilyRefusal({
      family: "Helvetica",
      available: true,
      monospace: false,
      requireMonospace: true,
    }),
  ).toBe("not-monospace");
});

it("gives no reason for an available proportional font where the row does not require fixed-width", () => {
  expect(
    fontFamilyRefusal({
      family: "Helvetica",
      available: true,
      monospace: false,
      requireMonospace: false,
    }),
  ).toBeNull();
});

it("gives no reason for an available fixed-width font", () => {
  expect(
    fontFamilyRefusal({
      family: "Menlo",
      available: true,
      monospace: true,
      requireMonospace: true,
    }),
  ).toBeNull();
});

it("gives no reason for an empty name", () => {
  expect(
    fontFamilyRefusal({ family: "  ", available: false, monospace: false, requireMonospace: true }),
  ).toBeNull();
});

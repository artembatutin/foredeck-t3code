import { describe, expect, it } from "vite-plus/test";

import { factoryFindingLocation } from "./reviewCard";

describe("factoryFindingLocation", () => {
  it("shows file:line, or the file alone for a whole-file finding", () => {
    expect(factoryFindingLocation("src/a.ts", 12)).toBe("src/a.ts:12");
    expect(factoryFindingLocation("src/a.ts", null)).toBe("src/a.ts");
  });
});

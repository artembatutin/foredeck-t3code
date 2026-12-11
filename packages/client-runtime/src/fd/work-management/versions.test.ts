import { describe, expect, it } from "@effect/vitest";
import type { WorkVersion } from "@t3tools/contracts/fd/work-management";

import { workVersionChoices } from "./versions.ts";

const version = (name: string, patch: Partial<WorkVersion> = {}): WorkVersion => ({
  id: name,
  name,
  releaseDate: null,
  released: false,
  archived: false,
  ...patch,
});

const versions = [
  version("1.3", { released: true }),
  version("1.4"),
  version("1.5"),
  version("2.0-beta"),
  version("0.9", { archived: true }),
];

describe("workVersionChoices", () => {
  it("offers the unreleased versions the item does not have", () => {
    const { choices, create } = workVersionChoices(versions, ["1.4"], "");
    expect(choices.map((entry) => entry.name)).toEqual(["1.5", "2.0-beta"]);
    expect(create).toBeNull();
  });

  it("filters by what is typed and offers to create a name no version has", () => {
    const typed = workVersionChoices(versions, [], " 2.0 ");
    expect(typed.choices.map((entry) => entry.name)).toEqual(["2.0-beta"]);
    expect(typed.create).toBe("2.0");
  });

  it("offers no create for a name a version has, released or archived included", () => {
    expect(workVersionChoices(versions, [], "1.3").create).toBeNull();
    expect(workVersionChoices(versions, [], "0.9").create).toBeNull();
    expect(workVersionChoices(versions, [], "1.5").create).toBeNull();
  });
});

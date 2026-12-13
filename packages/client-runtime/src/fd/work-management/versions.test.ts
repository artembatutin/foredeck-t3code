import { describe, expect, it } from "@effect/vitest";
import type { WorkVersion } from "@t3tools/contracts/fd/work-management";

import {
  workReleaseInput,
  workReleaseTargets,
  workVersionChoices,
  workVersionCountChanges,
  workVersionFilterChoices,
} from "./versions.ts";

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

  it("lists dated versions first, nearest date first, then undated ones in project order", () => {
    const { choices } = workVersionChoices(
      [
        version("1.4"),
        version("2.0", { releaseDate: "2027-03-01" }),
        version("1.6"),
        version("1.5", { releaseDate: "2027-01-15" }),
      ],
      [],
      "",
    );
    expect(choices.map((entry) => entry.name)).toEqual(["1.5", "2.0", "1.4", "1.6"]);
  });

  it("offers no create for a name a version has, released or archived included", () => {
    expect(workVersionChoices(versions, [], "1.3").create).toBeNull();
    expect(workVersionChoices(versions, [], "0.9").create).toBeNull();
    expect(workVersionChoices(versions, [], "1.5").create).toBeNull();
  });
});

describe("workVersionFilterChoices", () => {
  it("puts unreleased versions first and released or archived ones under the fold", () => {
    const { selected, unreleased, released } = workVersionFilterChoices(versions, []);
    expect(selected).toEqual([]);
    expect(unreleased.map((entry) => entry.name)).toEqual(["1.4", "1.5", "2.0-beta"]);
    expect(released.map((entry) => entry.name)).toEqual(["1.3", "0.9"]);
  });

  it("lists selected first, then dated unreleased by date, then undated by name", () => {
    const names = (list: ReadonlyArray<WorkVersion>) => list.map((entry) => entry.name);
    const choices = workVersionFilterChoices(
      [
        version("1.10"),
        version("0.8", { released: true, releaseDate: "2026-01-01" }),
        version("2.0", { releaseDate: "2027-03-01" }),
        version("1.9"),
        version("0.9", { released: true }),
        version("1.5", { releaseDate: "2027-01-15" }),
        version("1.2"),
        version("1.1", { releaseDate: "2027-05-01" }),
      ],
      ["1.9", "0.9"],
    );
    expect(names(choices.selected)).toEqual(["1.9", "0.9"]);
    expect(names(choices.unreleased)).toEqual(["1.5", "2.0", "1.1", "1.2", "1.10"]);
    expect(names(choices.released)).toEqual(["0.8"]);
  });
});

describe("workReleaseInput", () => {
  const sourceId = "source";

  it("releases on the date given and moves its open items where asked", () => {
    expect(
      workReleaseInput({
        sourceId,
        version: version("1.4"),
        releaseDate: "2026-12-10",
        moveOpenTo: "1.5",
      }),
    ).toEqual({
      sourceId,
      versionId: "1.4",
      released: true,
      releaseDate: "2026-12-10",
      moveOpenTo: "1.5",
    });
  });

  it("sends the date even when the version already has it, and leaves its open items", () => {
    expect(
      workReleaseInput({
        sourceId,
        version: version("1.4", { releaseDate: "2026-12-01" }),
        releaseDate: "2026-12-01",
        moveOpenTo: null,
      }),
    ).toEqual({ sourceId, versionId: "1.4", released: true, releaseDate: "2026-12-01" });
  });

  it("moves open items only to another unreleased version", () => {
    expect(workReleaseTargets(versions, version("1.4")).map((entry) => entry.name)).toEqual([
      "1.5",
      "2.0-beta",
    ]);
  });
});

describe("workVersionCountChanges", () => {
  const open = { fixVersions: ["1.4", "1.5"], status: "todo" } as const;

  it("counts a removed version's item out, open or done", () => {
    expect(workVersionCountChanges(open, { fixVersions: { add: [], remove: ["1.4"] } })).toEqual([
      { version: "1.4", total: -1, open: -1 },
    ]);
    expect(
      workVersionCountChanges(
        { ...open, status: "done" },
        { fixVersions: { add: [], remove: ["1.4"] } },
      ),
    ).toEqual([{ version: "1.4", total: -1, open: 0 }]);
  });

  it("counts an added version's item in, and ignores versions the item has or lacks", () => {
    expect(
      workVersionCountChanges(open, { fixVersions: { add: ["2.0", "1.5"], remove: ["3.0"] } }),
    ).toEqual([{ version: "2.0", total: 1, open: 1 }]);
    expect(
      workVersionCountChanges({ status: "todo" }, { fixVersions: { add: ["1.4"], remove: [] } }),
    ).toEqual([{ version: "1.4", total: 1, open: 1 }]);
  });

  it("moves the item between open and done in each of its versions", () => {
    expect(workVersionCountChanges(open, { status: "done" })).toEqual([
      { version: "1.4", total: 0, open: -1 },
      { version: "1.5", total: 0, open: -1 },
    ]);
    expect(
      workVersionCountChanges({ ...open, status: "cancelled" }, { status: "in_progress" }),
    ).toEqual([
      { version: "1.4", total: 0, open: 1 },
      { version: "1.5", total: 0, open: 1 },
    ]);
    expect(workVersionCountChanges(open, { status: "in_progress" })).toEqual([]);
  });

  it("moves nothing for a status it cannot tell before the write", () => {
    expect(workVersionCountChanges(open, { status: null })).toEqual([]);
    expect(workVersionCountChanges(open, { status: "unknown" })).toEqual([]);
  });
});

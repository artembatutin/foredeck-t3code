// oxlint-disable effecttsgo/node-builtin-import -- Exercises the real upstream catalog lookup in disposable Git repositories.
import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  findMisshapenForkCopy,
  findUntranslatedForkCopy,
  runUntranslatedForkCopy,
} from "./untranslatedForkCopy.ts";

const upstreamEnglish = { upstream: "Settings" };
const english = { ...upstreamEnglish, seeded: "Review queue", translated: "Delivery" };

describe("findUntranslatedForkCopy", () => {
  it("lists a fork key that still holds its English seed", () => {
    expect(
      findUntranslatedForkCopy({
        english,
        upstreamEnglish,
        locales: { de: { ...english, translated: "Lieferung" } },
      }),
    ).toEqual({ skipped: false, untranslated: { de: ["seeded"] } });
  });

  it("does not list a translated fork key", () => {
    expect(
      findUntranslatedForkCopy({
        english,
        upstreamEnglish,
        locales: { de: { ...english, seeded: "Prüfwarteschlange", translated: "Lieferung" } },
      }),
    ).toEqual({ skipped: false, untranslated: {} });
  });

  it("never lists an upstream key, even with an English value", () => {
    const report = findUntranslatedForkCopy({
      english,
      upstreamEnglish,
      locales: {
        de: { upstream: "Settings", seeded: "Prüfwarteschlange", translated: "Lieferung" },
      },
    });
    expect(report).toEqual({ skipped: false, untranslated: {} });
  });

  it("does not list an allowlisted key for that locale only", () => {
    expect(
      findUntranslatedForkCopy({
        english,
        upstreamEnglish,
        locales: { de: english, fr: english },
        allow: { de: { seeded: "Reads the same in German." } },
      }),
    ).toEqual({
      skipped: false,
      untranslated: { de: ["translated"], fr: ["seeded", "translated"] },
    });
  });

  it("compares tree values structurally", () => {
    const tree = { review: ["Review: ", { i: 1, v: "v" }] };
    expect(
      findUntranslatedForkCopy({
        english: tree,
        upstreamEnglish: {},
        locales: {
          // Same tree, serialized with another key order: still the English seed.
          de: JSON.parse('{ "review": ["Review: ", { "v": "v", "i": 1 }] }'),
          fr: { review: ["Revue : ", { i: 1, v: "v" }] },
        },
      }),
    ).toEqual({ skipped: false, untranslated: { de: ["review"] } });
  });

  it("skips when the upstream catalog is missing", () => {
    expect(
      findUntranslatedForkCopy({ english, upstreamEnglish: undefined, locales: { de: english } }),
    ).toEqual({ skipped: true });
  });
});

describe("findMisshapenForkCopy", () => {
  const plural = { t: "Plural", i: 1, d: { b: { one: "One tab", other: "Tabs" }, t: "p" } };

  it("lists a fork key holding a map of every language instead of its own string", () => {
    expect(
      findMisshapenForkCopy({
        english: { ...english, header: "Needs you" },
        upstreamEnglish,
        locales: {
          de: { ...english, header: { de: "Braucht dich", fr: "Vous attendent" } },
          fr: { ...english, header: "Vous attendent" },
        },
      }),
    ).toEqual({ de: ["header"] });
  });

  it("accepts a plural tree where English has one, and lists a string in its place", () => {
    expect(
      findMisshapenForkCopy({
        english: { ...english, tabs: plural },
        upstreamEnglish,
        locales: {
          de: {
            ...english,
            tabs: { ...plural, d: { b: { one: "Ein Tab", other: "Tabs" }, t: "p" } },
          },
          fr: { ...english, tabs: "Onglets" },
        },
      }),
    ).toEqual({ fr: ["tabs"] });
  });

  it("never lists an upstream key, and skips without upstream's catalog", () => {
    expect(
      findMisshapenForkCopy({
        english,
        upstreamEnglish,
        locales: { de: { ...english, upstream: { de: "Einstellungen" } } },
      }),
    ).toEqual({});
    expect(
      findMisshapenForkCopy({ english, upstreamEnglish: undefined, locales: { de: english } }),
    ).toBeUndefined();
  });
});

describe("runUntranslatedForkCopy on a checkout", () => {
  let root: string;
  const git = (...args: string[]) =>
    NodeChildProcess.execFileSync("git", args, { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  const write = (path: string, value: unknown) => {
    NodeFS.mkdirSync(NodePath.dirname(NodePath.join(root, path)), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(root, path), JSON.stringify(value));
  };

  beforeEach(() => {
    root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fd-untranslated-test-"));
    git("init", "--initial-branch=main");
    // These disposable repositories never use the contributor's hooks or identity.
    git("config", "core.hooksPath", NodePath.join(root, "no-hooks"));
    git("config", "commit.gpgSign", "false");
    git("config", "user.name", "Untranslated Copy Fixture");
    git("config", "user.email", "untranslated-copy@example.invalid");
    write("scripts/fd/untranslatedForkCopy.allow.json", {});
    for (const app of ["web", "mobile"]) {
      write(`apps/${app}/src/i18n/translations/en.json`, upstreamEnglish);
      write(`apps/${app}/src/i18n/translations/de.json`, upstreamEnglish);
    }
    git("add", ".");
    git("commit", "-m", "test: upstream catalogs");
    for (const app of ["web", "mobile"]) {
      write(`apps/${app}/src/i18n/translations/en.json`, english);
      write(`apps/${app}/src/i18n/translations/de.json`, { ...english, translated: "Lieferung" });
    }
  });

  afterEach(() => NodeFS.rmSync(root, { recursive: true, force: true }));

  it("reports seeded fork keys per app and locale against upstream/main", () => {
    git("update-ref", "refs/remotes/upstream/main", "HEAD");
    const lines: string[] = [];
    expect(runUntranslatedForkCopy(root, (line) => lines.push(line))).toBe(1);
    expect(lines).toEqual([
      "web de: 1 untranslated",
      '  seeded  "Review queue"',
      "mobile de: 1 untranslated",
      '  seeded  "Review queue"',
      "2 fork key(s) still hold their English seed",
    ]);
  });

  it("fails on a fork key not shaped like English, translated or not", () => {
    write("apps/web/src/i18n/translations/de.json", {
      ...english,
      seeded: "Prüfwarteschlange",
      translated: { de: "Lieferung", fr: "Livraison" },
    });
    write("apps/mobile/src/i18n/translations/de.json", {
      ...english,
      seeded: "Prüfwarteschlange",
      translated: "Lieferung",
    });
    git("update-ref", "refs/remotes/upstream/main", "HEAD");
    const lines: string[] = [];
    expect(runUntranslatedForkCopy(root, (line) => lines.push(line))).toBe(1);
    expect(lines).toEqual([
      "web de: 1 not shaped like English",
      '  translated  {"de":"Lieferung","fr":"Livraison"}',
      "0 fork key(s) still hold their English seed",
      "1 fork key(s) are not shaped like English",
    ]);
  });

  it("skips and succeeds when upstream/main can't be read", () => {
    const lines: string[] = [];
    expect(runUntranslatedForkCopy(root, (line) => lines.push(line))).toBe(0);
    expect(lines.filter((line) => line.includes("skipped"))).toHaveLength(2);
  });
});

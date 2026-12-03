// @effect-diagnostics nodeBuiltinImport:off globalConsole:off - A synchronous report over committed catalogs; it does not start an application runtime.
// Lists fork-only catalog keys whose value in another locale still equals the English seed.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

export type Catalog = Readonly<Record<string, unknown>>;
/** locale → key → reason it reads the same as English. */
export type AppAllowlist = Readonly<Record<string, Readonly<Record<string, string>>>>;

export type AppReport =
  | { readonly skipped: true }
  | {
      readonly skipped: false;
      /** locale → fork-only keys still holding the English value. */
      readonly untranslated: Readonly<Record<string, ReadonlyArray<string>>>;
    };

const APPS = { web: "apps/web", mobile: "apps/mobile" } as const;
const catalogDirectory = "src/i18n/translations";
const allowlistPath = "scripts/fd/untranslatedForkCopy.allow.json";

export function findUntranslatedForkCopy(input: {
  readonly english: Catalog;
  /** upstream/main's en.json; undefined when it can't be read. */
  readonly upstreamEnglish: Catalog | undefined;
  readonly locales: Readonly<Record<string, Catalog>>;
  readonly allow?: AppAllowlist | undefined;
}): AppReport {
  if (!input.upstreamEnglish) return { skipped: true };
  const upstream = input.upstreamEnglish;
  const forkKeys = Object.keys(input.english).filter((key) => !Object.hasOwn(upstream, key));
  const untranslated: Record<string, string[]> = {};
  for (const [locale, catalog] of Object.entries(input.locales)) {
    const allowed = input.allow?.[locale] ?? {};
    const keys = forkKeys.filter(
      (key) =>
        Object.hasOwn(catalog, key) &&
        !Object.hasOwn(allowed, key) &&
        NodeUtil.isDeepStrictEqual(catalog[key], input.english[key]),
    );
    if (keys.length > 0) untranslated[locale] = keys;
  }
  return { skipped: false, untranslated };
}

export function readUpstreamCatalog(root: string, path: string): Catalog | undefined {
  const shown = NodeChildProcess.spawnSync("git", ["show", `upstream/main:${path}`], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return shown.status === 0 ? JSON.parse(shown.stdout) : undefined;
}

const readJson = (path: string) => JSON.parse(NodeFS.readFileSync(path, "utf8"));

export function runUntranslatedForkCopy(root: string, log: (line: string) => void): number {
  const allowlist: Record<string, AppAllowlist> = readJson(NodePath.join(root, allowlistPath));
  let total = 0;
  for (const [app, appPath] of Object.entries(APPS)) {
    const directory = NodePath.join(root, appPath, catalogDirectory);
    const locales: Record<string, Catalog> = {};
    for (const file of NodeFS.readdirSync(directory).toSorted()) {
      if (file.endsWith(".json") && file !== "en.json") {
        locales[file.slice(0, -".json".length)] = readJson(NodePath.join(directory, file));
      }
    }
    const english: Catalog = readJson(NodePath.join(directory, "en.json"));
    const report = findUntranslatedForkCopy({
      english,
      upstreamEnglish: readUpstreamCatalog(root, `${appPath}/${catalogDirectory}/en.json`),
      locales,
      allow: allowlist[app],
    });
    if (report.skipped) {
      log(`${app}: skipped, upstream/main:${appPath}/${catalogDirectory}/en.json can't be read`);
      continue;
    }
    for (const [locale, keys] of Object.entries(report.untranslated)) {
      log(`${app} ${locale}: ${keys.length} untranslated`);
      for (const key of keys) log(`  ${key}  ${JSON.stringify(english[key])}`);
      total += keys.length;
    }
  }
  log(`${total} fork key(s) still hold their English seed`);
  return total > 0 ? 1 : 0;
}

if (
  NodeProcess.argv[1] &&
  NodeURL.fileURLToPath(import.meta.url) === NodePath.resolve(NodeProcess.argv[1])
) {
  NodeProcess.exit(runUntranslatedForkCopy(NodeProcess.cwd(), console.log));
}

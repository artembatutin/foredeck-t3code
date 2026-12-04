// `vp run fd:check [check:changed arguments]`: check:changed, then the server tests whose
// `Layer.mock` fake of a changed service misses a member the service gained. Such a fake
// typechecks and dies only when a test calls the missing member, far from check:changed's tests.
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { vitePlusCommand } from "../check-changed-command.ts";
import { comparisonBase, git, gitLines } from "../check-changed.ts";

const SERVER = "apps/server/";
const SERVER_SRC = "apps/server/src/";
const CODE = /\.(?:[cm]?[jt]sx?|astro)$/;
const TEST = /\.test\.[cm]?[jt]sx?$/;
const SERVICE = /\bclass\s+([A-Za-z_$][\w$]*)\s+extends\s+Context\.Service\b/g;
// Service shapes declare their members `readonly name: ...`.
const MEMBER = /^\s*readonly\s+([A-Za-z_$][\w$]*)\??\s*:/gm;
const MOCK = /\bLayer\.mock\(\s*([A-Za-z_$][\w$]*)(?:\.([A-Za-z_$][\w$]*))?\s*[,)]/g;
const NAMESPACE_IMPORT = /\bimport\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s+["']([^"']+)["']/g;
const NAMED_IMPORT =
  /\bimport\s+(?:type\s+)?(?:[A-Za-z_$][\w$]*\s*,\s*)?\{([^}]*)\}\s*from\s+["']([^"']+)["']/g;

export interface FakeSelection {
  readonly test: string;
  readonly service: string;
  readonly changedFile: string;
  // Members the service gained that the test file never names, so its fake cannot stub them.
  readonly members: ReadonlyArray<string>;
}

const dirname = (file: string) => file.slice(0, file.lastIndexOf("/"));
const basename = (file: string) => file.slice(file.lastIndexOf("/") + 1);

const normalize = (file: string) => {
  const parts: Array<string> = [];
  for (const part of file.split("/")) {
    if (part === "..") parts.pop();
    else if (part !== "." && part !== "") parts.push(part);
  }
  return parts.join("/");
};

// Repo imports name the extension; also accept extensionless and directory imports.
const importTargets = (from: string, specifier: string) => {
  if (!specifier.startsWith(".")) return [];
  const target = normalize(`${dirname(from)}/${specifier}`);
  return CODE.test(target) ? [target] : [`${target}.ts`, `${target}.tsx`, `${target}/index.ts`];
};

// The modules a test reaches each fake through: `Ns.Service` names Ns's module, a bare
// `Service` names the module it was imported from under that local name.
const fakedServices = (test: string, content: string) => {
  const namespaces = new Map<string, string>();
  for (const [, local, specifier] of content.matchAll(NAMESPACE_IMPORT)) {
    namespaces.set(local!, specifier!);
  }
  const named = new Map<string, { readonly name: string; readonly specifier: string }>();
  for (const [, list, specifier] of content.matchAll(NAMED_IMPORT)) {
    for (const entry of list!.split(",")) {
      const [name, local] = entry
        .trim()
        .replace(/^type\s+/, "")
        .split(/\s+as\s+/);
      if (name) named.set(local ?? name, { name, specifier: specifier! });
    }
  }
  const fakes: Array<{ readonly service: string; readonly modules: ReadonlyArray<string> }> = [];
  for (const [, first, member] of content.matchAll(MOCK)) {
    if (member) {
      const specifier = namespaces.get(first!);
      if (specifier) fakes.push({ service: member, modules: importTargets(test, specifier) });
    } else {
      const binding = named.get(first!);
      if (binding) {
        fakes.push({ service: binding.name, modules: importTargets(test, binding.specifier) });
      }
    }
  }
  return fakes;
};

// The test files check:changed runs: changed tests, and tests beside a changed code file.
export const checkChangedTests = (
  changedFiles: ReadonlyArray<string>,
  testFiles: Iterable<string>,
) => {
  const code = changedFiles.filter((file) => CODE.test(file));
  const prefixes = code.map((file) => `${dirname(file)}/${basename(file).replace(CODE, "")}.`);
  const tests = new Set(code.filter((file) => TEST.test(file)));
  for (const test of testFiles) {
    if (
      prefixes.some((prefix) => test.startsWith(prefix) && !test.slice(prefix.length).includes("/"))
    ) {
      tests.add(test);
    }
  }
  return tests;
};

const members = (content: string) =>
  new Set([...content.matchAll(MEMBER)].map(([, name]) => name!));

// Pure over file contents (`baseSources` lacks new files). Selects a test that fakes a changed
// service, imported from its module or its directory's index.ts, and never names a `readonly`
// member the service gained.
export const selectFakeTests = (input: {
  readonly changedFiles: ReadonlyArray<string>;
  readonly sources: ReadonlyMap<string, string>;
  readonly baseSources: ReadonlyMap<string, string>;
  readonly testFiles: ReadonlyMap<string, string>;
}): Array<FakeSelection> => {
  const services = new Map<
    string,
    { readonly names: ReadonlySet<string>; readonly gained: ReadonlyArray<string> }
  >();
  for (const file of input.changedFiles) {
    if (!file.startsWith(SERVER_SRC) || !CODE.test(file) || TEST.test(file)) continue;
    const content = input.sources.get(file);
    if (content === undefined) continue;
    const names = new Set([...content.matchAll(SERVICE)].map(([, name]) => name!));
    const before = members(input.baseSources.get(file) ?? "");
    const gained = [...members(content)].filter((member) => !before.has(member));
    if (names.size > 0 && gained.length > 0) services.set(file, { names, gained });
  }
  if (services.size === 0) return [];
  const alreadyRun = checkChangedTests(input.changedFiles, input.testFiles.keys());
  const selected: Array<FakeSelection> = [];
  for (const [test, content] of [...input.testFiles].sort(([a], [b]) => a.localeCompare(b))) {
    if (!test.startsWith(SERVER_SRC) || alreadyRun.has(test)) continue;
    const reasons = new Map<string, FakeSelection>();
    for (const fake of fakedServices(test, content)) {
      for (const [changedFile, { names, gained }] of services) {
        if (!names.has(fake.service)) continue;
        const barrel = `${dirname(changedFile)}/index.ts`;
        if (!fake.modules.some((module) => module === changedFile || module === barrel)) continue;
        const unnamed = gained.filter((member) => !new RegExp(`\\b${member}\\b`).test(content));
        if (unnamed.length > 0) {
          reasons.set(`${fake.service}\0${changedFile}`, {
            test,
            service: fake.service,
            changedFile,
            members: unnamed,
          });
        }
      }
    }
    selected.push(...reasons.values());
  }
  return selected;
};

// check:changed's only positional argument is the ref; --concurrency and --timeout take a value.
export const refFromArgs = (args: ReadonlyArray<string>): Option.Option<string> => {
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === "--concurrency" || arg === "--timeout") index++;
    else if (!arg.startsWith("-")) return Option.some(arg);
  }
  return Option.none();
};

const run = Effect.fn("fdCheck.run")(function* (
  command: string,
  args: ReadonlyArray<string>,
  cwd: string,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make(command, [...args], {
          cwd,
          stdout: "inherit",
          stderr: "inherit",
          forceKillAfter: "5 seconds",
        }),
      );
      return Number(yield* handle.exitCode) === 0;
    }),
  ).pipe(
    Effect.catch((error) => Console.error(`fd:check: ${error.message}`).pipe(Effect.as(false))),
  );
});

const select = Effect.fn("fdCheck.select")(function* (root: string, args: ReadonlyArray<string>) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { ref, base } = yield* comparisonBase(root, refFromArgs(args));
  const changed = yield* gitLines(root, ["diff", "--name-only", "--no-renames", base, "--"]);
  const untracked = yield* gitLines(root, ["ls-files", "--others", "--exclude-standard"]);
  const changedFiles = [...new Set([...changed, ...untracked])].sort();
  const read = (file: string) =>
    fs.readFileString(path.join(root, file)).pipe(Effect.option, Effect.map(Option.getOrUndefined));
  const sources = new Map<string, string>();
  const baseSources = new Map<string, string>();
  for (const file of changedFiles) {
    if (!file.startsWith(SERVER_SRC) || TEST.test(file)) continue;
    const content = yield* read(file);
    if (content !== undefined) sources.set(file, content);
    const before = yield* git(root, ["show", `${base}:${file}`]).pipe(Effect.option);
    if (Option.isSome(before)) baseSources.set(file, before.value.toString());
  }
  const testFiles = new Map<string, string>();
  for (const entry of yield* fs.readDirectory(path.join(root, SERVER_SRC), { recursive: true })) {
    const file = SERVER_SRC + entry.split(path.sep).join("/");
    if (!TEST.test(file) || file.includes("/node_modules/")) continue;
    const content = yield* read(file);
    if (content !== undefined) testFiles.set(file, content);
  }
  return {
    ref,
    base,
    selection: selectFakeTests({ changedFiles, sources, baseSources, testFiles }),
  };
});

const fdCheck = Effect.fn("fdCheck")(function* (args: ReadonlyArray<string>) {
  const path = yield* Path.Path;
  const root = yield* path.fromFileUrl(new URL("../..", import.meta.url));

  const checkChanged = yield* run(
    process.execPath,
    [path.join(root, "scripts/check-changed.ts"), ...args],
    root,
  );

  const selected = yield* select(root, args).pipe(
    Effect.catch((message) => Console.error(String(message)).pipe(Effect.as(undefined))),
  );
  if (!selected) return false;
  const { ref, base, selection } = selected;
  const tests = [...new Set(selection.map(({ test }) => test))];
  yield* Console.log(
    `\nfd:check: ${tests.length} test files fake a service that gained members since ${base.slice(0, 12)} (${ref})`,
  );
  for (const { test, service, changedFile, members } of selection) {
    yield* Console.log(
      `  ${test}  fakes ${service} (${changedFile}) without ${members.join(", ")}`,
    );
  }
  if (tests.length === 0) return checkChanged;

  const [command, commandArgs] = vitePlusCommand([
    "test",
    "run",
    ...tests.map((test) => test.slice(SERVER.length)),
  ]);
  const started = yield* Clock.currentTimeMillis;
  const fakes = yield* run(command, commandArgs, path.join(root, SERVER));
  const seconds = ((yield* Clock.currentTimeMillis) - started) / 1000;
  yield* Console.log(
    `\nfd:check: check:changed ${checkChanged ? "pass" : "FAIL"}, ` +
      `service fakes ${fakes ? "pass" : "FAIL"} (${tests.length} files, ${seconds.toFixed(1)}s)`,
  );
  return checkChanged && fakes;
});

if (import.meta.main) {
  fdCheck(process.argv.slice(2)).pipe(
    // exitCode, not a failed exit, so piped output is not cut off (as check:changed does).
    Effect.flatMap((ok) =>
      Effect.sync(() => {
        if (!ok) process.exitCode = 1;
      }),
    ),
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}

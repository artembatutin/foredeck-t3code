// `vp run fd:check [check:changed arguments]`: check:changed, then the server tests whose
// `Layer.mock` fake of a changed service misses a member the service gained. Such a fake
// passes `check` and dies only when a test calls the missing member, far from check:changed's tests.
// A killed test step gets its files run alone under a short limit, naming the ones that hang.
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { decide, readWorkspace } from "../../.github/scripts/ci-changes.cjs";
import { vitePlusCommand } from "../check-changed-command.ts";
import { comparisonBase, git, gitLines, splitTests } from "../check-changed.ts";

const SERVER = "apps/server/";
const SERVER_SRC = "apps/server/src/";
const CODE = /\.(?:[cm]?[jt]sx?|astro)$/;
const TEST = /\.test\.[cm]?[jt]sx?$/;
// What check:changed's test step runs; keep it equal to TEST in scripts/check-changed.ts.
const STEP_TEST = /\.(?:test|spec|story)\.[cm]?[jt]sx?$/;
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
  const tests = new Set(code.filter((file) => STEP_TEST.test(file)));
  for (const test of testFiles) {
    if (!STEP_TEST.test(test)) continue;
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

// Factory's main check sets it to the last commit whose main check passed, empty when none did;
// see LAST_PASSED_ENV in apps/server/src/fd/factory/FactoryMainCheck.ts.
export const LAST_PASSED_ENV = "FACTORY_MAIN_CHECK_LAST_PASSED";

// On main, the remote's main is HEAD itself, so a main check compares with the last commit a
// main check passed on, or the first parent when none did. A ref given by hand wins.
export const mainCheckArgs = (
  args: ReadonlyArray<string>,
  lastPassed: Option.Option<string>,
): ReadonlyArray<string> =>
  Option.isNone(lastPassed) || Option.isSome(refFromArgs(args))
    ? args
    : [...args, lastPassed.value === "" ? "HEAD^1" : lastPassed.value];

export const mainCheckSummary = (input: {
  readonly ref: string;
  readonly base: string;
  readonly changedFiles: ReadonlyArray<string>;
  readonly tests: ReadonlyArray<string>;
}) => {
  const since = `since ${input.base.slice(0, 12)} (${input.ref})`;
  const lines = [
    `fd:check: main check: ${input.changedFiles.length} files changed ${since}, ` +
      `${input.tests.length} test files beside them`,
    ...input.tests.map((test) => `  ${test}`),
  ];
  if (input.changedFiles.length > 0 && input.tests.length === 0) {
    lines.push(
      "fd:check: the main check selected no test for these changes; it runs no test, " +
        "only the other checks check:changed picks.",
    );
  }
  return lines;
};

// check:changed prints this header when it kills its test step; the step's output is lost.
const KILLED_TEST_STEP = /^> vp test \((\d+) files?\)\s+TIMEOUT\s+killed after (\d+)s\s*$/m;
const ANSI = /\u001b\[[0-9;]*m/g;

export const killedTestStep = (output: string) =>
  Option.fromNullishOr(output.replace(ANSI, "").match(KILLED_TEST_STEP)).pipe(
    Option.map(([, files, seconds]) => ({ files: Number(files), seconds: Number(seconds) })),
  );

export interface HangSearch {
  // Files that ran alone past the per-file limit.
  readonly unfinished: ReadonlyArray<string>;
  // Files that finished alone, passing or failing.
  readonly cleared: ReadonlyArray<string>;
  // Files the search never finished running before its own limit.
  readonly unreached: ReadonlyArray<string>;
}

// Runs each file alone, `concurrency` at a time. A file still running at `budgetSeconds` is
// interrupted with the rest and counts as unreached, so the search ends inside its budget.
export const searchHangingTests = Effect.fn("fdCheck.searchHangingTests")(function* <R>(
  files: ReadonlyArray<string>,
  runFile: (file: string) => Effect.Effect<unknown, never, R>,
  options: {
    readonly fileTimeoutSeconds: number;
    readonly budgetSeconds: number;
    readonly concurrency: number;
  },
) {
  const finished = new Map<string, boolean>();
  if (options.budgetSeconds > 0) {
    yield* Effect.forEach(
      files,
      (file) =>
        Effect.timeoutOption(runFile(file), `${options.fileTimeoutSeconds} seconds`).pipe(
          Effect.tap((result) => Effect.sync(() => finished.set(file, Option.isSome(result)))),
        ),
      { concurrency: options.concurrency, discard: true },
    ).pipe(Effect.timeoutOption(`${options.budgetSeconds} seconds`));
  }
  return {
    unfinished: files.filter((file) => finished.get(file) === false),
    cleared: files.filter((file) => finished.get(file) === true),
    unreached: files.filter((file) => !finished.has(file)),
  } satisfies HangSearch;
});

export const HANG_CAUSE =
  "fd:check: a test file usually hangs when it mocks a module with importOriginal while that " +
  "module is on an import cycle; the import deadlocks, so no per-test timeout fires.";

export const hangSearchReport = (
  search: HangSearch,
  options: { readonly fileTimeoutSeconds: number; readonly budgetSeconds: number },
) => {
  const lines = search.unfinished.map(
    (file) => `fd:check: ${file} did not finish within ${options.fileTimeoutSeconds}s`,
  );
  if (lines.length > 0) lines.push(HANG_CAUSE);
  if (search.unreached.length > 0) {
    lines.push(
      `fd:check: the search for hanging test files ran out of its ${options.budgetSeconds}s; ` +
        `${search.cleared.length} finished alone, ${search.unreached.length} not run to the end`,
      ...search.cleared.map((file) => `  cleared  ${file}`),
      ...search.unreached.map((file) => `  not reached  ${file}`),
    );
  } else if (search.unfinished.length === 0) {
    lines.push(
      `fd:check: each of the ${search.cleared.length} test files finished alone within ` +
        `${options.fileTimeoutSeconds}s; together they ran past check:changed's limit.`,
    );
  }
  return lines;
};

// After check:changed: when it killed its test step, the lines naming the files that hang.
// Lists the step's files and runs any only then. A killed step always fails the run.
export const diagnoseKilledTests = Effect.fn("fdCheck.diagnoseKilledTests")(function* <R1, R2>(
  checkChanged: { readonly ok: boolean; readonly output: string },
  options: {
    readonly testFiles: Effect.Effect<ReadonlyArray<string>, string, R1>;
    readonly runFile: (file: string) => Effect.Effect<unknown, never, R2>;
    readonly fileTimeoutSeconds: number;
    readonly budgetSeconds: number;
    readonly concurrency: number;
  },
) {
  if (Option.isNone(killedTestStep(checkChanged.output))) {
    return { ok: checkChanged.ok, lines: [] as Array<string> };
  }
  const files = yield* options.testFiles.pipe(Effect.result);
  if (files._tag === "Failure") {
    return {
      ok: false,
      lines: [`fd:check: could not list the killed test step's files: ${files.failure}`],
    };
  }
  const search = yield* searchHangingTests(files.success, options.runFile, options);
  return { ok: false, lines: ["", ...hangSearchReport(search, options)] };
});

const run = Effect.fn("fdCheck.run")(function* (
  command: string,
  args: ReadonlyArray<string>,
  cwd: string,
  output: "inherit" | "ignore" = "inherit",
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make(command, [...args], {
          cwd,
          stdout: output,
          stderr: output,
          forceKillAfter: "5 seconds",
        }),
      );
      return Number(yield* handle.exitCode) === 0;
    }),
  ).pipe(
    Effect.catch((error) => Console.error(`fd:check: ${error.message}`).pipe(Effect.as(false))),
  );
});

// Like `run`, but also returns stdout, passed through as it arrives.
const runTee = Effect.fn("fdCheck.runTee")(function* (
  command: string,
  args: ReadonlyArray<string>,
  cwd: string,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  let output = "";
  const decoder = new TextDecoder();
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make(command, [...args], {
          cwd,
          stderr: "inherit",
          // A pipe would turn off the colors check:changed passes on to a terminal.
          env: process.stdout.isTTY ? { FORCE_COLOR: "1" } : {},
          extendEnv: true,
          forceKillAfter: "5 seconds",
        }),
      );
      yield* Stream.runForEach(handle.stdout, (chunk) =>
        Effect.sync(() => {
          process.stdout.write(chunk);
          output += decoder.decode(chunk, { stream: true });
        }),
      );
      return { ok: Number(yield* handle.exitCode) === 0, output };
    }),
  ).pipe(
    Effect.catch((error) =>
      Console.error(`fd:check: ${error.message}`).pipe(Effect.as({ ok: false, output })),
    ),
  );
});

const changedSince = Effect.fn("fdCheck.changedSince")(function* (
  root: string,
  args: ReadonlyArray<string>,
) {
  const { ref, base } = yield* comparisonBase(root, refFromArgs(args));
  const changed = yield* gitLines(root, ["diff", "--name-only", "--no-renames", base, "--"]);
  const untracked = yield* gitLines(root, ["ls-files", "--others", "--exclude-standard"]);
  return { ref, base, changedFiles: [...new Set([...changed, ...untracked])].sort() };
});

// The vitest files of check:changed's test step, chosen as check:changed chooses them.
const testStepFiles = Effect.fn("fdCheck.testStepFiles")(function* (
  root: string,
  args: ReadonlyArray<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { changedFiles } = yield* changedSince(root, args);
  const code = yield* Effect.filter(
    changedFiles.filter((file) => CODE.test(file)),
    (file) => fs.exists(path.join(root, file)),
  );
  const candidates: Array<string> = [];
  for (const dir of new Set(changedFiles.filter((file) => CODE.test(file)).map(dirname))) {
    const entries = yield* fs
      .readDirectory(path.join(root, dir))
      .pipe(Effect.orElseSucceed(() => []));
    candidates.push(...entries.map((entry) => `${dir}/${entry}`));
  }
  // A removed source can leave its test behind; a removed test cannot run.
  const removed = changedFiles.filter(
    (file) => CODE.test(file) && !STEP_TEST.test(file) && !code.includes(file),
  );
  const tests = checkChangedTests([...code, ...removed], candidates);
  if (decide(changedFiles, readWorkspace(), false).affected.includes("t3")) {
    tests.add("apps/server/src/provider/AgentContextBudget.test.ts");
  }
  return splitTests(tests, yield* HostProcess.Platform).vitestTests;
});

// What a main check compares, refused when it is HEAD against itself: that would test nothing.
export const mainCheckScope = Effect.fn("fdCheck.mainCheckScope")(function* (
  root: string,
  args: ReadonlyArray<string>,
) {
  const scope = yield* changedSince(root, args);
  const head = (yield* git(root, ["rev-parse", "HEAD"])).toString().trim();
  if (scope.base === head) {
    return yield* Effect.fail(
      `fd:check: the main check compared ${head.slice(0, 12)} with itself (${scope.ref}), ` +
        "so it would test nothing; it fails instead of passing.",
    );
  }
  return scope;
});

const select = Effect.fn("fdCheck.select")(function* (root: string, args: ReadonlyArray<string>) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { ref, base, changedFiles } = yield* changedSince(root, args);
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

// A hung file was found by hand running each one alone for about 150s. The search stops so that
// fd:check ends inside Factory's default 30-minute verify limit.
const HANG_FILE_TIMEOUT_SECONDS = 150;
const HANG_SEARCH_CONCURRENCY = 4;
const HANG_SEARCH_BUDGET_SECONDS = 600;
const FD_CHECK_DEADLINE_SECONDS = 26 * 60;

const fdCheck = Effect.fn("fdCheck")(function* (
  givenArgs: ReadonlyArray<string>,
  lastPassed: Option.Option<string>,
) {
  const path = yield* Path.Path;
  const root = yield* path.fromFileUrl(new URL("../..", import.meta.url));
  const args = mainCheckArgs(givenArgs, lastPassed);
  if (Option.isSome(lastPassed)) {
    const scope = yield* Effect.zipWith(
      mainCheckScope(root, args),
      testStepFiles(root, args),
      (scope, tests) => ({ ...scope, tests }),
    ).pipe(
      Effect.catch((error) =>
        Console.error(typeof error === "string" ? error : error.message).pipe(Effect.as(undefined)),
      ),
    );
    if (!scope) return false;
    for (const line of mainCheckSummary(scope)) yield* Console.log(line);
  }

  const started = yield* Clock.currentTimeMillis;
  const checkChangedRun = yield* runTee(
    process.execPath,
    [path.join(root, "scripts/check-changed.ts"), ...args],
    root,
  );
  const elapsedSeconds = ((yield* Clock.currentTimeMillis) - started) / 1000;
  const diagnosis = yield* diagnoseKilledTests(checkChangedRun, {
    testFiles: testStepFiles(root, args).pipe(
      Effect.mapError((error) => (typeof error === "string" ? error : error.message)),
    ),
    runFile: (file) => {
      const [command, commandArgs] = vitePlusCommand(["test", "run", "--passWithNoTests", file]);
      return run(command, commandArgs, root, "ignore");
    },
    fileTimeoutSeconds: HANG_FILE_TIMEOUT_SECONDS,
    budgetSeconds: Math.min(
      HANG_SEARCH_BUDGET_SECONDS,
      Math.floor(FD_CHECK_DEADLINE_SECONDS - elapsedSeconds),
    ),
    concurrency: HANG_SEARCH_CONCURRENCY,
  });
  for (const line of diagnosis.lines) yield* Console.log(line);
  const checkChanged = diagnosis.ok;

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
  const fakesStarted = yield* Clock.currentTimeMillis;
  const fakes = yield* run(command, commandArgs, path.join(root, SERVER));
  const seconds = ((yield* Clock.currentTimeMillis) - fakesStarted) / 1000;
  yield* Console.log(
    `\nfd:check: check:changed ${checkChanged ? "pass" : "FAIL"}, ` +
      `service fakes ${fakes ? "pass" : "FAIL"} (${tests.length} files, ${seconds.toFixed(1)}s)`,
  );
  return checkChanged && fakes;
});

if (import.meta.main) {
  fdCheck(process.argv.slice(2), Option.fromNullishOr(process.env[LAST_PASSED_ENV])).pipe(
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

import { it as effectIt } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";
import { describe, expect, it } from "vite-plus/test";

import {
  diagnoseKilledTests,
  HANG_CAUSE,
  killedTestStep,
  refFromArgs,
  selectFakeTests,
} from "./check-fakes.ts";

const service = (name: string, members: ReadonlyArray<string>) =>
  `export class ${name} extends Context.Service<\n  ${name},\n  {\n` +
  members.map((member) => `    readonly ${member}: () => Effect.Effect<void>;\n`).join("") +
  `  }\n>()("${name}") {}\n`;

const dir = "apps/server/src/fd/factory";
const changed = `${dir}/FactoryThreadEffects.ts`;
const sources = new Map([
  [changed, service("FactoryThreadEffects", ["launchThread", "declineReviewerApprovals"])],
]);
const baseSources = new Map([[changed, service("FactoryThreadEffects", ["launchThread"])]]);
const gained = { members: ["declineReviewerApprovals"] };
const fake = (specifier: string) =>
  `import * as FactoryThreadEffects from "${specifier}";\n` +
  "const layer = Layer.mock(FactoryThreadEffects.FactoryThreadEffects)({});\n";

describe("selectFakeTests", () => {
  it("selects a test that fakes a service the changed file defines", () => {
    expect(
      selectFakeTests({
        changedFiles: [changed],
        sources,
        baseSources,
        testFiles: new Map([
          [`${dir}/FactoryRecord.test.ts`, fake("./FactoryThreadEffects.ts")],
          [
            "apps/server/src/fd/mcp/handlers.test.ts",
            "import { FactoryThreadEffects as Effects } from '../factory/FactoryThreadEffects.ts';\n" +
              "Layer.mock(\n  Effects,\n)({});\n",
          ],
          [
            "apps/server/src/fd/other/Barrel.test.ts",
            "import * as Factory from '../factory/index.ts';\nLayer.mock(Factory.FactoryThreadEffects)({});\n",
          ],
        ]),
      }),
    ).toEqual([
      {
        test: `${dir}/FactoryRecord.test.ts`,
        service: "FactoryThreadEffects",
        changedFile: changed,
        ...gained,
      },
      {
        test: "apps/server/src/fd/mcp/handlers.test.ts",
        service: "FactoryThreadEffects",
        changedFile: changed,
        ...gained,
      },
      {
        test: "apps/server/src/fd/other/Barrel.test.ts",
        service: "FactoryThreadEffects",
        changedFile: changed,
        ...gained,
      },
    ]);
  });

  it("skips a test that imports the module without faking the service", () => {
    expect(
      selectFakeTests({
        changedFiles: [changed],
        sources,
        baseSources,
        testFiles: new Map([
          [
            `${dir}/FactoryUses.test.ts`,
            'import * as FactoryThreadEffects from "./FactoryThreadEffects.ts";\n' +
              "const layer = FactoryThreadEffects.layer;\nLayer.mock(Other.FactoryThreadEffects)({});\n",
          ],
          [`${dir}/FactoryElsewhere.test.ts`, fake("./elsewhere/FactoryThreadEffects.ts")],
        ]),
      }),
    ).toEqual([]);
  });

  it("skips a test check:changed already runs beside the changed file", () => {
    expect(
      selectFakeTests({
        changedFiles: [changed],
        sources,
        baseSources,
        testFiles: new Map([
          [`${dir}/FactoryThreadEffects.test.ts`, fake("./FactoryThreadEffects.ts")],
          [`${dir}/FactoryThreadEffects.launch.test.ts`, fake("./FactoryThreadEffects.ts")],
        ]),
      }),
    ).toEqual([]);
  });

  it("skips a test check:changed already runs because it changed", () => {
    const test = `${dir}/FactoryRecord.test.ts`;
    expect(
      selectFakeTests({
        changedFiles: [changed, test],
        sources,
        baseSources,
        testFiles: new Map([[test, fake("./FactoryThreadEffects.ts")]]),
      }),
    ).toEqual([]);
  });

  it("selects nothing for a changed file that defines no service", () => {
    const helper = `${dir}/FactoryThreadEffects.ts`;
    expect(
      selectFakeTests({
        changedFiles: [helper],
        sources: new Map([
          [helper, "export interface Shape {\n  readonly declineReviewerApprovals: number;\n}\n"],
        ]),
        baseSources: new Map([[helper, "export interface Shape {}\n"]]),
        testFiles: new Map([[`${dir}/FactoryRecord.test.ts`, fake("./FactoryThreadEffects.ts")]]),
      }),
    ).toEqual([]);
  });

  it("skips a fake that stubs every member the service gained", () => {
    expect(
      selectFakeTests({
        changedFiles: [changed],
        sources,
        baseSources,
        testFiles: new Map([
          [
            `${dir}/FactoryRecord.test.ts`,
            fake("./FactoryThreadEffects.ts").replace(
              "({})",
              "({ declineReviewerApprovals: () => Effect.void })",
            ),
          ],
        ]),
      }),
    ).toEqual([]);
  });

  it("selects nothing when the changed service gained no member", () => {
    expect(
      selectFakeTests({
        changedFiles: [changed],
        sources: new Map([
          [changed, `${baseSources.get(changed)}export const layer = Layer.succeed();\n`],
        ]),
        baseSources,
        testFiles: new Map([[`${dir}/FactoryRecord.test.ts`, fake("./FactoryThreadEffects.ts")]]),
      }),
    ).toEqual([]);
  });

  it("treats every member of a new service file as gained", () => {
    expect(
      selectFakeTests({
        changedFiles: [changed],
        sources: baseSources,
        baseSources: new Map(),
        testFiles: new Map([[`${dir}/FactoryRecord.test.ts`, fake("./FactoryThreadEffects.ts")]]),
      }),
    ).toEqual([
      {
        test: `${dir}/FactoryRecord.test.ts`,
        service: "FactoryThreadEffects",
        changedFile: changed,
        members: ["launchThread"],
      },
    ]);
  });

  it("never selects a test because of a changed test file", () => {
    const changedTest = `${dir}/FactoryThreadEffects.test.ts`;
    expect(
      selectFakeTests({
        changedFiles: [changedTest],
        sources: new Map([[changedTest, service("FactoryThreadEffects", ["run", "stop"])]]),
        baseSources: new Map([[changedTest, service("FactoryThreadEffects", ["run"])]]),
        testFiles: new Map([
          [changedTest, service("FactoryThreadEffects", ["run", "stop"])],
          [`${dir}/FactoryRecord.test.ts`, fake("./FactoryThreadEffects.test.ts")],
        ]),
      }),
    ).toEqual([]);
  });
});

describe("refFromArgs", () => {
  it("reads check:changed's ref and skips flag values", () => {
    expect(refFromArgs(["--concurrency", "2", "--timeout", "60", "main"])).toEqual(
      Option.some("main"),
    );
    expect(refFromArgs(["--concurrency=2"])).toEqual(Option.none());
  });
});

const killedOutput = [
  "check:changed: 4 files since 8012b72da5ab (origin/main)",
  "",
  "> vp lint  pass  2.1s",
  "",
  "> vp test (3 files)  TIMEOUT  killed after 900s",
  "",
  "check:changed summary",
  "  pass  lint  2.1s",
  "  TIMEOUT  test (3 files)  killed after 900s",
].join("\n");

const passingOutput = [
  "check:changed: 4 files since 8012b72da5ab (origin/main)",
  "",
  "> vp test (3 files)  pass  41.0s",
  "",
  "check:changed summary",
  "  pass  test (3 files)  41.0s",
].join("\n");

// A fake runner: each file takes the given seconds of test-clock time, or never finishes.
const fakeRunner = (seconds: Record<string, number | "never">) => {
  const started: Array<string> = [];
  const runFile = (file: string) =>
    Effect.suspend(() => {
      started.push(file);
      const time = seconds[file]!;
      return time === "never" ? Effect.never : Effect.sleep(`${time} seconds`);
    });
  return { started, runFile };
};

describe("killedTestStep", () => {
  it("reads only the test step's kill line", () => {
    expect(killedTestStep(killedOutput)).toEqual(Option.some({ files: 3, seconds: 900 }));
    expect(
      killedTestStep("\u001b[1m> vp test (1 file)  TIMEOUT  killed after 60s\u001b[22m"),
    ).toEqual(Option.some({ files: 1, seconds: 60 }));
    expect(killedTestStep(passingOutput)).toEqual(Option.none());
    expect(killedTestStep("> vp react compiler (2 files)  TIMEOUT  killed after 900s")).toEqual(
      Option.none(),
    );
  });
});

describe("diagnoseKilledTests", () => {
  const options = { fileTimeoutSeconds: 150, budgetSeconds: 600, concurrency: 4 };

  effectIt.effect("names the file that never finishes and none of the files that did", () =>
    Effect.gen(function* () {
      const { runFile } = fakeRunner({
        "apps/server/src/a.test.ts": 20,
        "apps/server/src/hangs.test.ts": "never",
        "apps/web/src/c.test.ts": 40,
      });
      const fiber = yield* diagnoseKilledTests(
        { ok: false, output: killedOutput },
        {
          ...options,
          testFiles: Effect.succeed([
            "apps/server/src/a.test.ts",
            "apps/server/src/hangs.test.ts",
            "apps/web/src/c.test.ts",
          ]),
          runFile,
        },
      ).pipe(Effect.forkChild);
      yield* TestClock.adjust("150 seconds");
      const result = yield* Fiber.join(fiber);

      expect(result).toEqual({
        ok: false,
        lines: [
          "",
          "fd:check: apps/server/src/hangs.test.ts did not finish within 150s",
          HANG_CAUSE,
        ],
      });
    }),
  );

  effectIt.effect("lists the cleared and unreached files when the search runs out of time", () =>
    Effect.gen(function* () {
      const { runFile, started } = fakeRunner({
        "a.test.ts": 10,
        "hangs.test.ts": "never",
        "c.test.ts": 10,
        "slow.test.ts": 100,
        "e.test.ts": 10,
      });
      const fiber = yield* diagnoseKilledTests(
        { ok: false, output: killedOutput },
        {
          fileTimeoutSeconds: 150,
          budgetSeconds: 200,
          concurrency: 1,
          testFiles: Effect.succeed([
            "a.test.ts",
            "hangs.test.ts",
            "c.test.ts",
            "slow.test.ts",
            "e.test.ts",
          ]),
          runFile,
        },
      ).pipe(Effect.forkChild);
      yield* TestClock.adjust("200 seconds");
      const result = yield* Fiber.join(fiber);

      expect(started).toEqual(["a.test.ts", "hangs.test.ts", "c.test.ts", "slow.test.ts"]);
      expect(result).toEqual({
        ok: false,
        lines: [
          "",
          "fd:check: hangs.test.ts did not finish within 150s",
          HANG_CAUSE,
          "fd:check: the search for hanging test files ran out of its 200s; " +
            "2 finished alone, 2 not run to the end",
          "  cleared  a.test.ts",
          "  cleared  c.test.ts",
          "  not reached  slow.test.ts",
          "  not reached  e.test.ts",
        ],
      });
    }),
  );

  effectIt.effect("starts no test runs and prints nothing when no step was killed", () =>
    Effect.gen(function* () {
      const { runFile, started } = fakeRunner({ "a.test.ts": 10 });
      let listed = false;
      const testFiles = Effect.sync(() => {
        listed = true;
        return ["a.test.ts"];
      });
      for (const checkChanged of [
        { ok: true, output: passingOutput },
        { ok: false, output: passingOutput.replace("pass  41.0s", "FAIL  41.0s") },
      ]) {
        const result = yield* diagnoseKilledTests(checkChanged, {
          ...options,
          testFiles,
          runFile,
        });
        expect(result).toEqual({ ok: checkChanged.ok, lines: [] });
      }
      expect(listed).toBe(false);
      expect(started).toEqual([]);
    }),
  );

  effectIt.effect("fails the run after a killed step even when every file finishes alone", () =>
    Effect.gen(function* () {
      const { runFile } = fakeRunner({ "a.test.ts": 10, "b.test.ts": 30 });
      for (const ok of [false, true]) {
        const fiber = yield* diagnoseKilledTests(
          { ok, output: killedOutput },
          { ...options, testFiles: Effect.succeed(["a.test.ts", "b.test.ts"]), runFile },
        ).pipe(Effect.forkChild);
        yield* TestClock.adjust("30 seconds");
        const result = yield* Fiber.join(fiber);

        expect(result.ok).toBe(false);
        expect(result.lines).toEqual([
          "",
          "fd:check: each of the 2 test files finished alone within 150s; " +
            "together they ran past check:changed's limit.",
        ]);
      }
    }),
  );
});

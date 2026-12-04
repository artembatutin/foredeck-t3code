import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";

import { refFromArgs, selectFakeTests } from "./check-fakes.ts";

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

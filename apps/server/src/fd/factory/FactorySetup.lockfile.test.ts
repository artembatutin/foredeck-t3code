import { assert, describe, it } from "@effect/vitest";
import type { FactoryCommand } from "@t3tools/contracts/fd/factory";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import type * as ProcessRunner from "../../processRunner.ts";
import * as Factory from "./index.ts";
import { git, stateOf, withProject, type World } from "./testkit/deliveryHarness.ts";
import { offeredModels, reviewNow, selection, setSettings } from "./testkit/reviewed.ts";

/**
 * A project with no saved setup command, on the server's real stack: an author launch installs
 * from the lockfile the checkout holds, before its opening turn. No install really runs: the
 * harness's process hook records it and runs a no-op in its place.
 */

const service = Factory.FactoryService.FactoryService;
const identity = ["-c", "user.name=Ada Lovelace", "-c", "user.email=ada@example.com"];

const node = (script: string): FactoryCommand => ({
  executable: process.execPath,
  args: ["-e", script],
});
const passingVerify = node(`console.log("checks passed")`);
const noOp = node("");

const INSTALLERS = ["npm", "pnpm", "yarn", "bun"];

/** Commits `files` on main, so each delivery's worktree holds them. */
const commitOnMain = (world: World, files: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    for (const name of files)
      yield* fileSystem.writeFileString(path.join(world.root, name), "{}\n");
    yield* git(world.root, ["add", "-A"]);
    yield* git(world.root, [...identity, "commit", "--no-verify", "-m", "chore: add lockfiles"]);
  }).pipe(Effect.orDie);

const useSetup = (world: World, setupCommand: FactoryCommand | null) =>
  Effect.gen(function* () {
    const settings = yield* Factory.FactorySettings.FactorySettings;
    const current = yield* settings.get(world.projectId);
    yield* settings.set(world.projectId, { ...current, setupCommand });
  }).pipe(Effect.orDie);

interface Ran {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd: string | undefined;
  /** Provider turns started when it ran. */
  readonly turnsBefore: number;
}

/**
 * Records each package manager or saved setup run, with the turns started before it; a package
 * manager runs a no-op in its place.
 */
const recordSetups = (world: World, saved: FactoryCommand | null) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const runs: Array<Ran> = [];
    world.processes.around = (input: ProcessRunner.ProcessRunInput, run) => {
      const name = path.basename(input.command);
      const isSaved =
        saved !== null &&
        input.command === saved.executable &&
        JSON.stringify(input.args) === JSON.stringify(saved.args);
      if (!INSTALLERS.includes(name) && !isSaved) return run(input);
      runs.push({
        command: isSaved ? input.command : name,
        args: input.args ?? [],
        cwd: input.cwd,
        turnsBefore: world.provider.started.length,
      });
      return run({ ...input, command: noOp.executable, args: noOp.args });
    };
    return runs;
  });

const deliverOnce = (world: World) =>
  Effect.gen(function* () {
    const factory = yield* service;
    const { deliveryId } = yield* factory.start({ itemRef: world.itemRef }).pipe(Effect.orDie);
    return yield* world.launched(deliveryId);
  });

describe("Factory setup with no command saved", () => {
  it.live.each([
    { lockfile: "package-lock.json", command: "npm", args: ["ci"] },
    { lockfile: "pnpm-lock.yaml", command: "pnpm", args: ["install", "--frozen-lockfile"] },
  ])("runs $command's install in the worktree before the author, from $lockfile", (expected) =>
    withProject(passingVerify, (world) =>
      Effect.gen(function* () {
        yield* commitOnMain(world, [expected.lockfile]);
        const runs = yield* recordSetups(world, null);

        const author = yield* deliverOnce(world);

        assert.deepStrictEqual(
          runs.map(({ command, args, turnsBefore }) => ({ command, args, turnsBefore })),
          [{ command: expected.command, args: expected.args, turnsBefore: 0 }],
        );
        const fileSystem = yield* FileSystem.FileSystem;
        assert.strictEqual(
          yield* fileSystem.realPath(runs[0]?.cwd ?? "").pipe(Effect.orDie),
          yield* fileSystem.realPath(author.worktreePath).pipe(Effect.orDie),
        );
        assert.strictEqual(world.provider.started.length, 1);
      }),
    ),
  );

  it.live("runs no setup when the checkout holds two managers' lockfiles", () =>
    withProject(passingVerify, (world) =>
      Effect.gen(function* () {
        yield* commitOnMain(world, ["package-lock.json", "pnpm-lock.yaml"]);
        const runs = yield* recordSetups(world, null);

        yield* deliverOnce(world);

        assert.deepStrictEqual(runs, []);
        assert.strictEqual(world.provider.started.length, 1);
      }),
    ),
  );

  it.live("runs the saved command as saved, never the lockfile's install", () =>
    withProject(passingVerify, (world) =>
      Effect.gen(function* () {
        yield* commitOnMain(world, ["package-lock.json"]);
        const saved = node(`console.log("own setup")`);
        yield* useSetup(world, saved);
        const runs = yield* recordSetups(world, saved);

        yield* deliverOnce(world);

        assert.deepStrictEqual(
          runs.map(({ command, args, turnsBefore }) => ({ command, args, turnsBefore })),
          [{ command: saved.executable, args: saved.args, turnsBefore: 0 }],
        );
      }),
    ),
  );

  it.live(
    "reads the lockfile of the commit the worktree is made from, not the checkout's files",
    () =>
      withProject(passingVerify, (world) =>
        Effect.gen(function* () {
          // The owner's checkout has a lockfile the base commit does not.
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          yield* fileSystem
            .writeFileString(path.join(world.root, "package-lock.json"), "{}\n")
            .pipe(Effect.orDie);
          const runs = yield* recordSetups(world, null);

          yield* deliverOnce(world);

          assert.deepStrictEqual(runs, []);
          assert.strictEqual(world.provider.started.length, 1);
        }),
      ),
  );

  it.live("installs from the base commit's lockfile though the checkout no longer has it", () =>
    withProject(passingVerify, (world) =>
      Effect.gen(function* () {
        yield* commitOnMain(world, ["pnpm-lock.yaml"]);
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* fileSystem.remove(path.join(world.root, "pnpm-lock.yaml")).pipe(Effect.orDie);
        const runs = yield* recordSetups(world, null);

        yield* deliverOnce(world);

        assert.deepStrictEqual(
          runs.map(({ command, args, turnsBefore }) => ({ command, args, turnsBefore })),
          [{ command: "pnpm", args: ["install", "--frozen-lockfile"], turnsBefore: 0 }],
        );
      }),
    ),
  );
});

describe("a review with no setup command saved", () => {
  const author = selection("author-model");

  it.live("binds the committed lockfile's install and runs it as bound", () =>
    withProject(
      passingVerify,
      (world) =>
        Effect.gen(function* () {
          yield* commitOnMain(world, ["package-lock.json"]);
          yield* setSettings(world, { verifyCommand: passingVerify, roles: { author } });
          const npmCi = { executable: "npm", args: ["ci"] };

          const preview = yield* Effect.flatMap(service, (factory) =>
            factory.previewReviewedExecution({
              projectId: world.projectId,
              runtimeCeiling: "full-access",
            }),
          ).pipe(Effect.orDie);
          assert.deepStrictEqual(preview.setupCommand, npmCi);
          const reviewed = yield* reviewNow(world);
          assert.deepStrictEqual(reviewed.setupCommand, npmCi);

          const runs = yield* recordSetups(world, null);
          const { deliveryId } = yield* Effect.flatMap(service, (factory) =>
            factory.start({ itemRef: world.itemRef, reviewedExecution: reviewed }),
          ).pipe(Effect.orDie);
          assert.deepStrictEqual(
            (yield* stateOf(deliveryId)).reviewedExecution?.setupCommand,
            npmCi,
          );
          yield* world.launched(deliveryId);
          assert.deepStrictEqual(
            runs.map(({ command, args, turnsBefore }) => ({ command, args, turnsBefore })),
            [{ command: "npm", args: ["ci"], turnsBefore: 0 }],
          );
        }),
      { providers: offeredModels() },
    ),
  );

  it.live("binds no setup for a lockfile the checkout has not committed", () =>
    withProject(
      passingVerify,
      (world) =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          yield* fileSystem
            .writeFileString(path.join(world.root, "package-lock.json"), "{}\n")
            .pipe(Effect.orDie);
          yield* setSettings(world, { verifyCommand: passingVerify, roles: { author } });
          assert.isNull((yield* reviewNow(world)).setupCommand);
        }),
      { providers: offeredModels() },
    ),
  );
});

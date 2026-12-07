import type { FactoryCommand, FactoryLockfileSetup } from "@t3tools/contracts/fd/factory";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

/** In the order a checkout holding several lockfiles reads them. */
export const PACKAGE_MANAGERS = [
  { name: "pnpm", lockfiles: ["pnpm-lock.yaml"], install: ["install", "--frozen-lockfile"] },
  { name: "yarn", lockfiles: ["yarn.lock"], install: ["install", "--frozen-lockfile"] },
  { name: "bun", lockfiles: ["bun.lock", "bun.lockb"], install: ["install", "--frozen-lockfile"] },
  { name: "npm", lockfiles: ["package-lock.json", "npm-shrinkwrap.json"], install: ["ci"] },
] as const;

/** Which of `files` the checkout at `root` holds, in their order; an unreadable one is absent. */
export const presentIn = Effect.fn("lockfileSetup.presentIn")(function* (
  root: string,
  files: ReadonlyArray<string>,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const present: Array<string> = [];
  for (const file of files) {
    const found = yield* fileSystem
      .exists(path.join(root, file))
      .pipe(Effect.orElseSucceed(() => false));
    if (found) present.push(file);
  }
  return present;
});

export const lockfilesIn = (root: string) =>
  presentIn(
    root,
    PACKAGE_MANAGERS.flatMap(({ lockfiles }) => lockfiles),
  );

/**
 * The install of the one package manager whose lockfile the checkout holds. None without a
 * lockfile, or with lockfiles of several managers, where picking one would be a guess.
 */
export const lockfileSetup = (lockfiles: ReadonlyArray<string>): FactoryLockfileSetup | null => {
  const managers = PACKAGE_MANAGERS.filter((manager) =>
    manager.lockfiles.some((lockfile) => lockfiles.includes(lockfile)),
  );
  const [manager] = managers;
  if (manager === undefined || managers.length > 1) return null;
  const lockfile = lockfiles.find((candidate) =>
    manager.lockfiles.some((own) => own === candidate),
  );
  if (lockfile === undefined) return null;
  return { command: { executable: manager.name, args: [...manager.install] }, lockfile };
};

/**
 * The setup command a run uses: the saved one, or with none saved the install of the checkout's
 * lockfile, or none.
 */
export const resolveSetupCommand = Effect.fn("lockfileSetup.resolveSetupCommand")(function* (
  saved: FactoryCommand | null,
  root: string,
) {
  if (saved !== null) return saved;
  return lockfileSetup(yield* lockfilesIn(root))?.command ?? null;
});

import type { FactoryCommand, FactoryLockfileSetup } from "@t3tools/contracts/fd/factory";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";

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

const LOCKFILES = PACKAGE_MANAGERS.flatMap(({ lockfiles }) => lockfiles);

export const lockfilesIn = (root: string) => presentIn(root, LOCKFILES);

/**
 * The lockfiles the commit `ref` names holds at its root, read from git in the checkout at
 * `root`: what a worktree made from it will have, whatever that checkout's own files hold. None
 * when git cannot read the ref.
 */
const lockfilesAtCommit = Effect.fn("lockfileSetup.lockfilesAtCommit")(function* (
  root: string,
  ref: string,
) {
  // A leading dash would reach git as an option.
  if (ref.startsWith("-")) return [];
  const git = yield* GitVcsDriver.GitVcsDriver;
  const listed = yield* git
    .execute({
      operation: "lockfileSetup.lockfilesAtCommit",
      cwd: root,
      args: ["ls-tree", "--name-only", `${ref}^{commit}`, "--", ...LOCKFILES],
      allowNonZeroExit: true,
      timeoutMs: 30_000,
    })
    .pipe(Effect.catchTags({ GitCommandError: () => Effect.undefined }));
  if (listed === undefined || listed.exitCode !== 0) return [];
  const names = listed.stdout.split("\n").map((name) => name.trim());
  return LOCKFILES.filter((lockfile) => names.includes(lockfile));
});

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
 * The setup command a run uses: the saved one, or with none saved the install of the lockfile
 * the checkout at `root` holds, or none.
 */
export const resolveSetupCommand = Effect.fn("lockfileSetup.resolveSetupCommand")(function* (
  saved: FactoryCommand | null,
  root: string,
) {
  if (saved !== null) return saved;
  return lockfileSetup(yield* lockfilesIn(root))?.command ?? null;
});

/** As `resolveSetupCommand`, for the commit `ref` names rather than a checkout's files. */
export const resolveSetupCommandAtCommit = Effect.fn("lockfileSetup.resolveSetupCommandAtCommit")(
  function* (saved: FactoryCommand | null, root: string, ref: string) {
    if (saved !== null) return saved;
    return lockfileSetup(yield* lockfilesAtCommit(root, ref))?.command ?? null;
  },
);

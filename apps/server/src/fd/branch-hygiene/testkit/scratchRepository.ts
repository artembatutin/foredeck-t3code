// oxlint-disable effecttsgo/node-builtin-import -- Fixtures drive git against scratch folders directly.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as Effect from "effect/Effect";

/** A bare `origin` and a clone of it in a temporary folder, with `main` pushed. */
export const makeScratchRepository = Effect.acquireRelease(
  Effect.sync(() => {
    const folder = NodeFS.realpathSync(
      NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fd-branch-hygiene-")),
    );
    const origin = NodePath.join(folder, "origin.git");
    const root = NodePath.join(folder, "project");
    const at = (cwd: string, ...args: ReadonlyArray<string>) =>
      NodeChildProcess.execFileSync(
        "git",
        ["-c", "user.name=Ada Lovelace", "-c", "user.email=ada@example.com", "-C", cwd, ...args],
        {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
          env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" },
        },
      ).trim();
    const git = (...args: ReadonlyArray<string>) => at(root, ...args);
    const write = (file: string, text: string, cwd = root) => {
      NodeFS.mkdirSync(NodePath.dirname(NodePath.join(cwd, file)), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(cwd, file), text);
    };
    /** Commits `file` in a checkout and answers the commit. */
    const commit = (file: string, cwd = root) => {
      write(file, `${file}\n`, cwd);
      at(cwd, "add", "--", file);
      at(cwd, "commit", "--quiet", "--no-verify", "-m", `add ${file}`);
      return at(cwd, "rev-parse", "HEAD");
    };
    at(folder, "init", "--quiet", "--bare", "--initial-branch=main", origin);
    at(folder, "init", "--quiet", "--initial-branch=main", root);
    commit("readme.md");
    git("remote", "add", "origin", origin);
    git("push", "--quiet", "--set-upstream", "origin", "main");
    git("remote", "set-head", "origin", "main");

    /** A branch off main with its own commits, pushed unless told not to; main stays checked out. */
    const branch = (
      name: string,
      options: { readonly commits?: number; readonly push?: boolean } = {},
    ) => {
      git("switch", "--quiet", "--create", name, "main");
      for (let index = 0; index < (options.commits ?? 1); index += 1) {
        commit(`${name.replaceAll("/", "-")}-${index}.txt`);
      }
      if (options.push !== false) git("push", "--quiet", "--set-upstream", "origin", name);
      git("switch", "--quiet", "main");
      return git("rev-parse", name);
    };
    /** Merges a branch into main with a merge commit and pushes main, as a host's merge does. */
    const merge = (name: string) => {
      git("merge", "--quiet", "--no-ff", "--no-edit", name);
      git("push", "--quiet", "origin", "main");
    };
    const worktree = (name: string) => {
      const path = NodePath.join(folder, "worktrees", name.replaceAll("/", "-"));
      git("worktree", "add", "--quiet", path, name);
      return path;
    };
    const branches = (cwd = root) =>
      at(cwd, "for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads/").split("\n");
    /** Every ref and worktree of both repositories, to show that nothing changed. */
    const everything = () =>
      [git("for-each-ref"), at(origin, "for-each-ref"), git("worktree", "list")].join("\n");
    return {
      folder,
      origin,
      root,
      at,
      git,
      write,
      commit,
      branch,
      merge,
      worktree,
      branches,
      everything,
    };
  }),
  ({ folder }) => Effect.sync(() => NodeFS.rmSync(folder, { recursive: true, force: true })),
);
export type ScratchRepository = Effect.Success<typeof makeScratchRepository>;

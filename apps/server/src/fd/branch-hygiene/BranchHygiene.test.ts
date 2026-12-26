// oxlint-disable effecttsgo/node-builtin-import -- Fixtures remove files behind the service's back.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";
import type {
  BranchKeepReason,
  CleanupRemoveResult,
  CleanupTarget,
} from "@t3tools/contracts/fd/branch-hygiene";
import * as Effect from "effect/Effect";

import { projectId, withBranches, withTwoRepositories } from "./testkit/service.ts";

const local = (name: string, sha: string): CleanupTarget => ({
  kind: "branch",
  scope: "local",
  remote: null,
  name,
  sha,
});
const remote = (name: string, sha: string, on = "origin"): CleanupTarget => ({
  kind: "branch",
  scope: "remote",
  remote: on,
  name,
  sha,
});
const remove = (
  targets: ReadonlyArray<CleanupTarget>,
  confirmed: ReadonlyArray<BranchKeepReason> = [],
) => ({ projectId, targets: targets.map((target) => ({ target, confirmed })) });
const outcomes = (result: CleanupRemoveResult) =>
  result.outcomes.map(({ outcome, reason }) => reason ?? outcome);
const listing = { projectId, status: "all", offset: 0, limit: 100 } as const;

describe("listing branches", () => {
  it.effect.each([
    { git: "Git's own counting", oldGit: false },
    { git: "a Git that cannot count", oldGit: true },
  ])("counts ahead and behind on diverged branches with $git", ({ oldGit }) =>
    withBranches(
      ({ repo, service }) =>
        Effect.gen(function* () {
          repo.branch("feature/ahead", { commits: 3 });
          repo.branch("feature/merged", { commits: 2 });
          repo.merge("feature/merged");
          repo.branch("feature/level", { commits: 0, push: false });

          const result = yield* service.list({ ...listing, scope: "local" });

          assert.deepStrictEqual(
            Object.fromEntries(
              result.entries.map((entry) => [
                entry.name,
                [entry.ahead, entry.behind, entry.merged, entry.unpushed],
              ]),
            ),
            {
              // Main gained two commits and the merge after both branches started.
              "feature/ahead": [3, 3, false, false],
              "feature/merged": [0, 1, true, false],
              "feature/level": [0, 0, true, false],
              main: [0, 0, true, false],
            },
          );
          assert.strictEqual(result.base, "origin/main");
          assert.deepStrictEqual(result.remotes, [
            { name: "origin", branchCount: 3, deletable: true },
          ]);
          assert.strictEqual(result.localCount, 4);
          assert.strictEqual(result.mergedCount, 3);
        }),
      { oldGit },
    ),
  );

  it.effect("pages what matches, and says what uses each branch and why it stays", () =>
    withBranches(({ repo, service, world }) =>
      Effect.gen(function* () {
        repo.branch("feature/a", { push: false });
        repo.branch("feature/b");
        repo.branch("feature/c", { commits: 0 });
        const worktree = repo.worktree("feature/c");
        world.threads = [{ branch: "feature/a" }];
        world.open = [{ head: "feature/b", title: "#7 Add b", url: "https://host/7" }];
        world.claims = [{ branch: "feature/b", status: "active" }];

        const page = yield* service.list({
          ...listing,
          scope: "local",
          query: "FEATURE/",
          limit: 2,
        });
        assert.strictEqual(page.total, 3);
        assert.strictEqual(page.entries.length, 2);
        assert.strictEqual(page.nextOffset, 2);

        const unmerged = yield* service.list({ ...listing, scope: "local", status: "unmerged" });
        const byName = new Map(unmerged.entries.map((entry) => [entry.name, entry]));
        assert.deepStrictEqual([...byName.keys()].toSorted(), ["feature/a", "feature/b"]);
        assert.deepStrictEqual(byName.get("feature/a")?.keep, [
          "unmerged",
          "unpushed",
          "open_thread",
        ]);
        assert.deepStrictEqual(byName.get("feature/b")?.keep, [
          "open_pull_request",
          "active_delivery",
          "unmerged",
        ]);
        assert.deepStrictEqual(
          byName.get("feature/b")?.uses.map(({ kind, label }) => [kind, label]),
          [
            ["pull_request", "#7 Add b"],
            ["delivery", "item-0"],
          ],
        );
        const merged = yield* service.list({ ...listing, scope: "local", query: "feature/c" });
        assert.deepStrictEqual(merged.entries[0]?.keep, ["checked_out"]);
        assert.deepStrictEqual(merged.entries[0]?.uses, [
          { kind: "worktree", label: worktree, id: worktree, active: true },
        ]);
      }),
    ),
  );

  it.effect("reads a remote's divergence again only after a ref moved", () =>
    withBranches(({ repo, service, world }) =>
      Effect.gen(function* () {
        repo.branch("feature/a");
        const walks = () =>
          world.ran.filter((args) => args.some((arg) => arg.includes("ahead-behind"))).length;
        yield* service.list({ ...listing, scope: "remote" });
        yield* service.list({ ...listing, scope: "remote", offset: 1 });
        assert.strictEqual(walks(), 1);
        repo.branch("feature/b");
        const after = yield* service.list({ ...listing, scope: "remote" });
        assert.strictEqual(walks(), 2);
        assert.isTrue(after.entries.some(({ name }) => name === "feature/b"));
      }),
    ),
  );
});

describe("removing", () => {
  it.effect("deletes a merged branch here and on origin, with its worktree", () =>
    withBranches(({ repo, service }) =>
      Effect.gen(function* () {
        const sha = repo.branch("feature/done");
        const path = repo.worktree("feature/done");
        repo.merge("feature/done");

        const preview = yield* service.preview({ projectId });
        assert.deepStrictEqual(preview.remove, [
          { kind: "worktree", path, branch: "feature/done", sha },
          local("feature/done", sha),
          remote("feature/done", sha),
        ]);
        const result = yield* service.remove(remove(preview.remove));

        assert.deepStrictEqual(outcomes(result), ["removed", "removed", "removed"]);
        assert.isFalse(NodeFS.existsSync(path));
        assert.deepStrictEqual(repo.branches(), ["main"]);
        assert.deepStrictEqual(repo.branches(repo.origin), ["main"]);
        // Git's own record of the branch on origin went with it.
        assert.notInclude(repo.git("for-each-ref"), "feature/done");
      }),
    ),
  );

  it.effect("a preview changes nothing", () =>
    withBranches(
      ({ repo, service }) =>
        Effect.gen(function* () {
          repo.branch("feature/done");
          repo.worktree("feature/done");
          repo.merge("feature/done");
          repo.branch("feature/left", { push: false });
          const before = repo.everything();

          const preview = yield* service.preview({ projectId });

          assert.strictEqual(preview.remove.length, 3);
          assert.strictEqual(preview.propose.length, 1);
          assert.strictEqual(repo.everything(), before);
        }),
      {
        proposeAfterDays: 0,
        claims: [{ branch: "feature/left", status: "cancelled", endedAt: "1970-01-01T00:00:00Z" }],
      },
    ),
  );

  it.effect.each(["untracked.txt", "readme.md"])(
    "keeps a worktree with a changed %s, and its branch, whatever is confirmed",
    (file) =>
      withBranches(({ repo, service }) =>
        Effect.gen(function* () {
          const sha = repo.branch("feature/done");
          const path = repo.worktree("feature/done");
          repo.merge("feature/done");
          repo.write(file, "edited\n", path);

          const preview = yield* service.preview({ projectId });
          assert.deepStrictEqual(preview.remove, []);
          assert.deepStrictEqual(preview.kept, [
            { reason: "dirty", count: 1 },
            { reason: "checked_out", count: 2 },
          ]);
          const result = yield* service.remove(
            remove(
              [
                { kind: "worktree", path, branch: "feature/done", sha },
                local("feature/done", sha),
                remote("feature/done", sha),
              ],
              ["dirty", "checked_out"],
            ),
          );

          assert.deepStrictEqual(outcomes(result), ["dirty", "checked_out", "checked_out"]);
          assert.strictEqual(NodeFS.readFileSync(NodePath.join(path, file), "utf8"), "edited\n");
          assert.include(repo.branches(repo.origin), "feature/done");
        }),
      ),
  );

  it.effect("finishes a removal that stopped partway, and never over a real change", () =>
    withBranches(({ repo, service }) =>
      Effect.gen(function* () {
        const targets: CleanupTarget[] = [];
        for (const name of ["feature/stuck", "feature/edited"]) {
          const path = repo.worktree((repo.branch(name, { commits: 4 }), repo.merge(name), name));
          targets.push({
            kind: "worktree",
            path,
            branch: name,
            sha: repo.git("rev-parse", name),
          });
          for (const file of NodeFS.readdirSync(path)) {
            if (file !== ".git") NodeFS.rmSync(NodePath.join(path, file));
          }
          if (name === "feature/edited") repo.write("notes.txt", "mine\n", path);
        }
        const states = yield* service.worktrees({ projectId });
        assert.deepStrictEqual(
          states.worktrees.map(({ state }) => state),
          ["clean", "half_removed", "half_removed"],
        );

        const result = yield* service.remove(remove(targets));

        assert.deepStrictEqual(outcomes(result), ["removed", "dirty"]);
        const edited = targets[1];
        assert.isTrue(
          edited?.kind === "worktree" && NodeFS.existsSync(NodePath.join(edited.path, "notes.txt")),
        );
      }),
    ),
  );

  it.effect("never removes a worktree a thread or delivery works in", () =>
    withBranches(({ repo, service, world }) =>
      Effect.gen(function* () {
        const sha = repo.branch("feature/done", { commits: 0 });
        const path = repo.worktree("feature/done");
        const target: CleanupTarget = { kind: "worktree", path, branch: "feature/done", sha };
        const all = ["in_use", "active_delivery", "open_thread"] as const;

        // A background command can outlive the settle.
        world.threads = [
          { worktreePath: NodePath.join(path, "sub"), working: true, settled: true },
        ];
        assert.deepStrictEqual(outcomes(yield* service.remove(remove([target], all))), ["in_use"]);
        world.threads = [];
        world.claims = [{ branch: "feature/done", status: "active" }];
        assert.deepStrictEqual(outcomes(yield* service.remove(remove([target], all))), [
          "active_delivery",
        ]);
        // An idle open thread only asks first, so a new branch with no commits yet is not swept up.
        world.claims = [];
        world.threads = [{ worktreePath: path }];
        assert.deepStrictEqual((yield* service.preview({ projectId })).remove, []);
        assert.deepStrictEqual(outcomes(yield* service.remove(remove([target]))), ["open_thread"]);
        assert.deepStrictEqual(outcomes(yield* service.remove(remove([target], ["open_thread"]))), [
          "removed",
        ]);
      }),
    ),
  );

  it.effect("keeps a branch an open pull request merges from or into, and all when unread", () =>
    withBranches(({ repo, service, world }) =>
      Effect.gen(function* () {
        const head = repo.branch("feature/head", { commits: 0 });
        const base = repo.branch("feature/base", { commits: 0 });
        const targets = [
          local("feature/head", head),
          remote("feature/head", head),
          local("feature/base", base),
          remote("feature/base", base),
        ];
        const confirmed = ["open_pull_request", "pull_requests_unreadable"] as const;
        world.open = [{ head: "feature/head", base: "feature/base" }];
        assert.deepStrictEqual((yield* service.preview({ projectId })).remove, []);
        assert.deepStrictEqual(
          outcomes(yield* service.remove(remove(targets, confirmed))),
          targets.map(() => "open_pull_request"),
        );

        world.open = [];
        world.knowledge = "unreadable";
        assert.deepStrictEqual((yield* service.preview({ projectId })).remove, []);
        assert.deepStrictEqual(
          outcomes(yield* service.remove(remove(targets, confirmed))),
          targets.map(() => "pull_requests_unreadable"),
        );
        assert.strictEqual(repo.branches(repo.origin).length, 3);
      }),
    ),
  );

  it.effect("never deletes on upstream, nor on an origin that pushes there", () =>
    withBranches(({ repo, service }) =>
      Effect.gen(function* () {
        const sha = repo.branch("feature/theirs", { commits: 0 });
        const upstream = NodePath.join(repo.folder, "upstream.git");
        repo.at(repo.folder, "clone", "--quiet", "--bare", repo.origin, upstream);
        repo.git("remote", "add", "upstream", upstream);
        repo.git("fetch", "--quiet", "upstream");
        const every = ["other_remote", "unmerged", "pull_requests_unsupported"] as const;

        assert.deepStrictEqual(
          outcomes(
            yield* service.remove(remove([remote("feature/theirs", sha, "upstream")], every)),
          ),
          ["other_remote"],
        );
        assert.isTrue(
          (yield* service.preview({ projectId })).remove.every(
            (target) => target.kind === "branch" && target.remote !== "upstream",
          ),
        );

        repo.git("remote", "set-url", "--push", "origin", upstream);
        assert.deepStrictEqual(
          outcomes(yield* service.remove(remove([remote("feature/theirs", sha)], every))),
          ["other_remote"],
        );
        const restored = yield* Effect.flip(
          service.restore({
            projectId,
            scope: "remote",
            remote: "origin",
            name: "feature/again",
            sha,
          }),
        );
        assert.strictEqual(restored.code, "remote_refused");
        assert.deepStrictEqual(repo.branches(upstream).toSorted(), ["feature/theirs", "main"]);
        assert.include(repo.branches(repo.origin), "feature/theirs");
      }),
    ),
  );

  it.effect("keeps the default and protected branches, but not a merged one Factory made", () =>
    withBranches(
      ({ repo, service, world }) =>
        Effect.gen(function* () {
          const main = repo.git("rev-parse", "main");
          const release = repo.branch("release/fd-1", { commits: 0 });
          const exact = repo.branch("keep-me", { commits: 0 });
          const targets = [
            remote("main", main),
            local("release/fd-1", release),
            local("keep-me", exact),
          ];
          world.claims = [{ branch: "keep-me", status: "done" }];
          assert.deepStrictEqual(outcomes(yield* service.remove(remove(targets))), [
            "default_branch",
            "protected",
            "protected",
          ]);
          assert.deepStrictEqual((yield* service.preview({ projectId })).kept, []);

          world.claims = [
            { branch: "keep-me", status: "done" },
            { branch: "release/fd-1", status: "done" },
          ];
          assert.deepStrictEqual(outcomes(yield* service.remove(remove(targets))), [
            "default_branch",
            "removed",
            "protected",
          ]);
        }),
      { patterns: ["release/*", "keep-me"] },
    ),
  );

  it.effect("deletes unmerged or unpushed work only with each reason confirmed", () =>
    withBranches(({ repo, service }) =>
      Effect.gen(function* () {
        const target = local("feature/wip", repo.branch("feature/wip", { push: false }));
        const tries: ReadonlyArray<
          readonly [ReadonlyArray<BranchKeepReason>, BranchKeepReason | "removed"]
        > = [
          [[], "unmerged"],
          [["unmerged"], "unpushed"],
          [["unmerged", "unpushed"], "removed"],
        ];
        for (const [confirmed, outcome] of tries) {
          assert.deepStrictEqual(outcomes(yield* service.remove(remove([target], confirmed))), [
            outcome,
          ]);
        }
        assert.deepStrictEqual(repo.branches(), ["main"]);
      }),
    ),
  );

  it.effect("counts a head the host squashed as merged only when told", () =>
    withBranches(({ repo, service }) =>
      Effect.gen(function* () {
        const sha = repo.branch("feature/squashed");
        const targets = [local("feature/squashed", sha), remote("feature/squashed", sha)];
        assert.deepStrictEqual(outcomes(yield* service.remove(remove(targets))), [
          "unmerged",
          "unmerged",
        ]);
        assert.deepStrictEqual(
          outcomes(yield* service.remove(remove(targets), { mergedHeads: new Set([sha]) })),
          ["removed", "removed"],
        );
      }),
    ),
  );

  it.effect("keeps a branch that moved since it was shown, here or only on origin", () =>
    withBranches(({ repo, service }) =>
      Effect.gen(function* () {
        const sha = repo.branch("feature/moving", { commits: 0 });
        const elsewhere = NodePath.join(repo.folder, "elsewhere");
        repo.at(repo.folder, "clone", "--quiet", repo.origin, elsewhere);
        repo.at(elsewhere, "switch", "--quiet", "feature/moving");
        const pushed = repo.commit("later.txt", elsewhere);
        repo.at(elsewhere, "push", "--quiet", "origin", "feature/moving");

        assert.deepStrictEqual(
          outcomes(yield* service.remove(remove([remote("feature/moving", sha)]))),
          ["moved"],
        );
        assert.strictEqual(repo.at(repo.origin, "rev-parse", "feature/moving"), pushed);

        yield* service.fetch({ projectId });
        repo.git("branch", "--force", "feature/moving", "origin/feature/moving");
        assert.deepStrictEqual(
          outcomes(
            yield* service.remove(
              remove([local("feature/moving", sha), remote("feature/moving", sha)]),
            ),
          ),
          ["moved", "moved"],
        );
      }),
    ),
  );

  it.effect("counts a branch the host already deleted as gone", () =>
    withBranches(({ repo, service }) =>
      Effect.gen(function* () {
        const gone = repo.branch("feature/gone", { commits: 0 });
        const there = repo.branch("feature/there", { commits: 0 });
        repo.at(repo.origin, "branch", "-D", "feature/gone");

        assert.deepStrictEqual(
          outcomes(
            yield* service.remove(
              remove([remote("feature/gone", gone), remote("feature/there", there)]),
            ),
          ),
          ["removed", "removed"],
        );
        assert.notInclude(repo.git("for-each-ref", "refs/remotes/"), "feature/");
      }),
    ),
  );

  it.effect("proposes what a cancelled delivery left once its item is done", () =>
    withBranches(({ repo, service, world }) =>
      Effect.gen(function* () {
        const sha = repo.branch("feature/first", { push: false });
        const cancelled = { branch: "feature/first", status: "cancelled", workKey: "a" } as const;
        world.claims = [cancelled];
        assert.deepStrictEqual((yield* service.preview({ projectId })).propose, []);

        world.claims = [cancelled, { branch: "feature/first-2", status: "done", workKey: "a" }];
        const preview = yield* service.preview({ projectId });
        assert.deepStrictEqual(preview.remove, []);
        assert.deepStrictEqual(preview.propose, [
          {
            target: local("feature/first", sha),
            keep: ["unmerged", "unpushed"],
            ahead: 1,
            subject: "add feature-first-0.txt",
            delivery: "item-0",
            endedAt: "2026-01-01T00:00:00.000Z",
          },
        ]);
      }),
    ),
  );
});

describe("restoring", () => {
  it.effect("brings a deleted branch back at its commit, here and on origin", () =>
    withBranches(({ repo, service }) =>
      Effect.gen(function* () {
        const sha = repo.branch("feature/back");
        const targets = [local("feature/back", sha), remote("feature/back", sha)];
        yield* service.remove(remove(targets, ["unmerged"]));
        assert.deepStrictEqual(repo.branches(repo.origin), ["main"]);

        const at = { projectId, name: "feature/back", sha } as const;
        yield* service.restore({ ...at, scope: "remote", remote: "origin" });
        yield* service.restore({ ...at, scope: "local", remote: null });

        assert.strictEqual(repo.at(repo.origin, "rev-parse", "feature/back"), sha);
        assert.strictEqual(repo.git("rev-parse", "feature/back"), sha);
        assert.strictEqual(
          repo.git("rev-parse", "--abbrev-ref", "feature/back@{upstream}"),
          "origin/feature/back",
        );
      }),
    ),
  );

  it.effect("never moves a branch that exists again", () =>
    withBranches(({ repo, service }) =>
      Effect.gen(function* () {
        const old = repo.git("rev-parse", "main");
        const sha = repo.branch("feature/new");
        for (const scope of ["local", "remote"] as const) {
          const error = yield* Effect.flip(
            service.restore({
              projectId,
              scope,
              remote: scope === "local" ? null : "origin",
              name: "feature/new",
              sha: old,
            }),
          );
          assert.strictEqual(error.code, "branch_exists");
        }
        assert.strictEqual(repo.git("rev-parse", "feature/new"), sha);
        assert.strictEqual(repo.at(repo.origin, "rev-parse", "feature/new"), sha);
      }),
    ),
  );
});

describe("a project that tracks several repositories", () => {
  const inRepository = (repository: string, target: CleanupTarget): CleanupTarget => ({
    ...target,
    repository,
  });

  it.effect("lists each repository's branches and says which one a branch is in", () =>
    withTwoRepositories(({ api, web, service }) =>
      Effect.gen(function* () {
        api.branch("feature/api");
        web.branch("feature/web", { push: false });

        const listed = yield* service.list({ ...listing, scope: "local" });

        assert.deepStrictEqual(
          listed.entries.map(({ repository, name, unpushed }) => [repository, name, unpushed]),
          [
            ["api", "feature/api", false],
            ["api", "main", false],
            ["web", "feature/web", true],
            ["web", "main", false],
          ],
        );
        assert.strictEqual(listed.localCount, 4);
        assert.deepStrictEqual(listed.remotes, [
          { name: "origin", branchCount: 3, deletable: true },
        ]);
        const onlyWeb = yield* service.list({ ...listing, scope: "local", repository: "web" });
        assert.deepStrictEqual(
          onlyWeb.entries.map(({ repository, name }) => `${repository}:${name}`).toSorted(),
          ["web:feature/web", "web:main"],
        );
        const worktrees = yield* service.worktrees({ projectId });
        assert.deepStrictEqual(
          worktrees.worktrees.map(({ repository, path }) => [repository, path]),
          [
            ["api", api.root],
            ["web", web.root],
          ],
        );
      }),
    ),
  );

  it.effect("cleans up the merged branch of each, here and on its own origin", () =>
    withTwoRepositories(({ api, web, service }) =>
      Effect.gen(function* () {
        const apiSha = api.branch("feature/export");
        const webSha = web.branch("feature/export");
        api.merge("feature/export");
        web.merge("feature/export");

        const preview = yield* service.preview({ projectId });
        assert.deepStrictEqual(preview.remove, [
          inRepository("api", local("feature/export", apiSha)),
          inRepository("api", remote("feature/export", apiSha)),
          inRepository("web", local("feature/export", webSha)),
          inRepository("web", remote("feature/export", webSha)),
        ]);
        const result = yield* service.remove(remove(preview.remove));

        assert.deepStrictEqual(outcomes(result), ["removed", "removed", "removed", "removed"]);
        for (const repo of [api, web]) {
          assert.deepStrictEqual(repo.branches(), ["main"]);
          assert.deepStrictEqual(repo.branches(repo.origin), ["main"]);
        }
        // The owner's own checkouts stay where they were.
        assert.strictEqual(api.git("branch", "--show-current"), "main");
        assert.strictEqual(web.git("branch", "--show-current"), "main");
      }),
    ),
  );

  it.effect("keeps a branch with an unpushed commit in the second, and goes on in the first", () =>
    withTwoRepositories(({ api, web, service }) =>
      Effect.gen(function* () {
        const apiSha = api.branch("feature/export");
        const webSha = web.branch("feature/export");
        api.merge("feature/export");
        web.merge("feature/export");
        web.git("switch", "--quiet", "feature/export");
        const later = web.commit("later.txt");
        web.git("switch", "--quiet", "main");

        const targets = [
          inRepository("api", local("feature/export", apiSha)),
          inRepository("web", local("feature/export", later)),
          inRepository("web", remote("feature/export", webSha)),
        ];
        const result = yield* service.remove(remove(targets));

        assert.deepStrictEqual(outcomes(result), ["removed", "unmerged", "removed"]);
        assert.deepStrictEqual(api.branches(), ["main"]);
        assert.deepStrictEqual(web.branches(), ["feature/export", "main"]);
        assert.strictEqual(web.git("rev-parse", "feature/export"), later);
      }),
    ),
  );

  it.effect("judges and deletes a branch only in the repository a target names", () =>
    withTwoRepositories(({ api, web, service }) =>
      Effect.gen(function* () {
        const apiSha = api.branch("feature/same", { commits: 0 });
        const webSha = web.branch("feature/same", { commits: 0 });
        assert.strictEqual(apiSha, api.git("rev-parse", "main"));

        const result = yield* service.remove(
          remove([inRepository("api", local("feature/same", apiSha))]),
        );

        assert.deepStrictEqual(outcomes(result), ["removed"]);
        assert.deepStrictEqual(api.branches(), ["main"]);
        assert.deepStrictEqual(web.branches(), ["feature/same", "main"]);
        assert.strictEqual(web.git("rev-parse", "feature/same"), webSha);
        // The project's own folder holds no repository, so a target naming none finds nothing.
        assert.deepStrictEqual(
          outcomes(yield* service.remove(remove([local("feature/same", webSha)]))),
          ["failed"],
        );
        assert.deepStrictEqual(web.branches(), ["feature/same", "main"]);
      }),
    ),
  );

  it.effect("reads tips and restores a deleted branch in the repository named", () =>
    withTwoRepositories(({ web, service }) =>
      Effect.gen(function* () {
        const sha = web.branch("feature/back");
        web.merge("feature/back");
        const tips = yield* service.tips({
          projectId,
          repository: "web",
          names: ["feature/back"],
        });
        assert.deepStrictEqual(tips, [
          inRepository("web", local("feature/back", sha)),
          inRepository("web", remote("feature/back", sha)),
        ] as ReadonlyArray<unknown>);
        yield* service.remove(remove(tips));
        assert.deepStrictEqual(web.branches(), ["main"]);

        yield* service.restore({
          projectId,
          repository: "web",
          scope: "local",
          remote: null,
          name: "feature/back",
          sha,
        });
        assert.deepStrictEqual(web.branches(), ["feature/back", "main"]);
      }),
    ),
  );
});

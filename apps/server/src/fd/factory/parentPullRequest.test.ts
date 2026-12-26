import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { AuthWorkReadScope, AuthWorkWriteScope } from "@t3tools/contracts/auth";
import {
  SourceControlProviderError,
  SourceControlProviderKind,
} from "@t3tools/contracts/sourceControl";
import {
  type WorkItemDetail,
  WorkItemId,
  type WorkItemRef,
  WorkSourceId,
} from "@t3tools/contracts/fd/work-management";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ServerConfig from "../../config.ts";
import * as SourceControlProviderRegistry from "../../sourceControl/SourceControlProviderRegistry.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import type { WorkActor } from "../work-management/index.ts";
import { itemWorkBaseRef, type ParentChainItem } from "./git/startBase.ts";
import { openParentPullRequest } from "./parentPullRequest.ts";

const layer = GitVcsDriver.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "fd-factory-parent-pr-" })),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(NodeCrypto.layer),
  Layer.provideMerge(NodeServices.layer),
);

const git = (cwd: string, args: ReadonlyArray<string>) =>
  Effect.flatMap(GitVcsDriver.GitVcsDriver, (driver) =>
    driver.execute({ operation: "test.git", cwd, args, timeoutMs: 10_000 }),
  ).pipe(Effect.map((result) => result.stdout.trim()));

const commit = (cwd: string, message: string) =>
  git(cwd, [
    "-c",
    "user.name=Ada Lovelace",
    "-c",
    "user.email=ada@example.com",
    "commit",
    "--no-verify",
    "--no-gpg-sign",
    "--allow-empty",
    "-m",
    message,
  ]);

const sourceId = WorkSourceId.make("6f0c1d2e-0000-4000-8000-000000000002");
const refOf = (key: string): WorkItemRef => ({ sourceId, itemId: WorkItemId.make(key) });
const actor: WorkActor = {
  id: "factory:delivery-1",
  grants: [AuthWorkReadScope, AuthWorkWriteScope],
  label: "Factory",
};

/** Epic KEY-5 with tickets KEY-6 and KEY-7, all to do. */
const makeWork = () => {
  const item = (key: string, parent: string | null) => ({
    ref: refOf(key),
    kind: "jira" as const,
    key,
    title: `Item ${key}`,
    status: "todo" as string,
    parent: parent === null ? null : WorkItemId.make(parent),
    url: `https://tracker.example.com/browse/${key}`,
    invalid: null,
  });
  const items = new Map(
    [item("KEY-5", null), item("KEY-6", "KEY-5"), item("KEY-7", "KEY-5")].map((it) => [it.key, it]),
  );
  const comments: Array<{ readonly ref: WorkItemRef; readonly body: string }> = [];
  const requestIds = new Set<string>();
  const work = {
    getItem: (_: WorkActor, { ref }: { readonly ref: WorkItemRef }) =>
      Effect.succeed(items.get(ref.itemId) as unknown as WorkItemDetail),
    listItems: (_: WorkActor, query: { readonly parent?: string }) =>
      Effect.succeed({
        items: [...items.values()].filter((it) => it.parent === query.parent),
        nextCursor: null,
        stale: false,
      }),
    refresh: () => Effect.void,
    addComment: (
      _: WorkActor,
      input: {
        readonly ref: WorkItemRef;
        readonly body: string;
        readonly clientRequestId?: string;
      },
    ) =>
      Effect.sync(() => {
        if (input.clientRequestId !== undefined) {
          if (requestIds.has(input.clientRequestId)) return { commentId: null };
          requestIds.add(input.clientRequestId);
        }
        comments.push({ ref: input.ref, body: input.body });
        return { commentId: String(comments.length) };
      }),
    findComment: (_: WorkActor, input: { readonly ref: WorkItemRef; readonly text: string }) =>
      Effect.succeed(
        Option.fromNullishOr(
          comments.find(
            (comment) =>
              comment.ref.itemId === input.ref.itemId && comment.body.includes(input.text),
          ),
        ),
      ),
  } as unknown as Parameters<typeof openParentPullRequest>[0]["work"];
  const done = (key: string) => {
    items.get(key)!.status = "done";
  };
  return { work, comments, done };
};

interface HostedRequest {
  readonly number: number;
  readonly url: string;
  readonly baseRefName: string;
  readonly headRefName: string;
  readonly title: string;
  readonly body: string;
  readonly draft: boolean;
}

/** A host holding the pull requests created through it; `fails` refuses each create. */
const makeHost = (options: { readonly fails?: boolean } = {}) => {
  const created: Array<HostedRequest> = [];
  const provider = {
    listChangeRequests: ({ headSelector }: { readonly headSelector: string }) =>
      Effect.sync(() => created.filter((pr) => pr.headRefName === headSelector)),
    createChangeRequest: (input: {
      readonly cwd: string;
      readonly baseRefName: string;
      readonly headSelector: string;
      readonly title: string;
      readonly bodyFile: string;
      readonly draft?: boolean;
    }) =>
      options.fails === true
        ? Effect.fail(
            new SourceControlProviderError({
              provider: SourceControlProviderKind.make("github"),
              operation: "createChangeRequest",
              cwd: input.cwd,
              detail: "The host refused the pull request.",
            }),
          )
        : Effect.flatMap(FileSystem.FileSystem, (fileSystem) =>
            fileSystem.readFileString(input.bodyFile),
          ).pipe(
            Effect.orDie,
            Effect.map((body) => {
              const number = 40 + created.length;
              created.push({
                number,
                url: `https://github.com/acme/alpha/pull/${number}`,
                baseRefName: input.baseRefName,
                headRefName: input.headSelector,
                title: input.title,
                body,
                draft: input.draft === true,
              });
            }),
          ),
  };
  const registry = SourceControlProviderRegistry.SourceControlProviderRegistry.of({
    resolve: () => Effect.succeed(provider),
  } as unknown as SourceControlProviderRegistry.SourceControlProviderRegistry["Service"]);
  return { created, registry };
};

/**
 * A remote with `main`, the project's checkout cloned from it, and the epic's branch made from
 * `main` the way a child's start makes it, recording `main` as its base. `land` adds a commit to
 * the epic's branch on the remote, as a child's merged pull request does.
 */
const project = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-factory-parent-pr-repo-" });
  const remote = path.join(root, "remote.git");
  const checkout = path.join(root, "checkout");
  const host = path.join(root, "host");
  yield* git(root, ["init", "--bare", "-b", "main", remote]);
  yield* git(root, ["clone", "--quiet", remote, host]);
  yield* git(host, ["checkout", "-b", "main"]);
  yield* commit(host, "chore: root");
  yield* git(host, ["push", "--quiet", "origin", "main"]);
  yield* git(root, ["clone", "--quiet", remote, checkout]);
  const epic: ParentChainItem = {
    ref: refOf("KEY-5"),
    kind: "jira",
    key: "KEY-5",
    title: "Item KEY-5",
    parent: null,
  };
  yield* itemWorkBaseRef({
    cwd: checkout,
    branches: { topLevelStart: "default", parentBranchPattern: "release/{key}" },
    item: { ...epic, ref: refOf("KEY-6"), key: "KEY-6", parent: WorkItemId.make("KEY-5") },
    read: () => Effect.succeed(epic),
  });
  yield* git(host, ["fetch", "--quiet", "origin"]);
  yield* git(host, ["checkout", "--quiet", "-b", "release/KEY-5", "origin/release/KEY-5"]);
  const land = (subject: string) =>
    Effect.gen(function* () {
      yield* commit(host, subject);
      yield* git(host, ["push", "--quiet", "origin", "release/KEY-5"]);
    });
  return { checkout, land };
});

const childPullRequests: Record<string, { readonly number: number; readonly url: string }> = {
  "KEY-6": { number: 11, url: "https://github.com/acme/alpha/pull/11" },
  "KEY-7": { number: 12, url: "https://github.com/acme/alpha/pull/12" },
};

/** The close-out step for `child`, as Factory runs it once the child's item is set done. */
const closeOut = (input: {
  readonly cwd: string;
  readonly child: string;
  readonly work: Parameters<typeof openParentPullRequest>[0]["work"];
  readonly registry: SourceControlProviderRegistry.SourceControlProviderRegistry["Service"];
  readonly draft?: boolean;
  readonly projectRepository?: string | null;
}) =>
  openParentPullRequest({
    cwd: input.cwd,
    child: refOf(input.child),
    childPullRequestUrl: childPullRequests[input.child]?.url ?? null,
    projectRepository:
      input.projectRepository === undefined ? "acme/alpha" : input.projectRepository,
    branches: {
      parentBranchPattern: "release/{key}",
      parentPullRequestDraft: input.draft ?? false,
    },
    work: input.work,
    actor,
    noteKey: `factory:delivery-${input.child}`,
    pullRequestOf: (ref) => Effect.succeed(childPullRequests[ref.itemId]),
  }).pipe(
    Effect.provideService(
      SourceControlProviderRegistry.SourceControlProviderRegistry,
      input.registry,
    ),
  );

describe("openParentPullRequest", () => {
  it.effect.each([false, true])(
    "opens one pull request into the recorded base once the last child is done (draft %s)",
    (draft) =>
      Effect.gen(function* () {
        const { checkout, land } = yield* project;
        const { work, comments, done } = makeWork();
        const { created, registry } = makeHost();

        // The first child merges into the epic's branch: its sibling is still to do.
        yield* land("feat: KEY-6 lands");
        done("KEY-6");
        const first = yield* closeOut({ cwd: checkout, child: "KEY-6", work, registry, draft });
        assert.strictEqual(first.type, "skipped");
        assert.deepStrictEqual(created, []);

        yield* land("feat: KEY-7 lands");
        done("KEY-7");
        const last = yield* closeOut({ cwd: checkout, child: "KEY-7", work, registry, draft });
        assert.strictEqual(last.type, "opened");
        assert.lengthOf(created, 1);
        const [opened] = created;
        assert.strictEqual(opened?.headRefName, "release/KEY-5");
        assert.strictEqual(opened?.baseRefName, "main");
        assert.strictEqual(opened?.draft, draft);
        assert.strictEqual(opened?.title, "KEY-5: Item KEY-5");
        assert.include(opened?.body, "https://tracker.example.com/browse/KEY-5");
        assert.include(
          opened?.body,
          "KEY-6: Item KEY-6 (#11, https://github.com/acme/alpha/pull/11)",
        );
        assert.include(
          opened?.body,
          "KEY-7: Item KEY-7 (#12, https://github.com/acme/alpha/pull/12)",
        );
        // A top-level parent has no parent's pull request to speak of.
        assert.notInclude(opened?.body, "Merged by hand");

        // The parent gets a note linking it, and is never set done.
        assert.deepStrictEqual(
          comments.map(({ ref, body }) => [ref.itemId, body.includes(opened?.url ?? "-")]),
          [["KEY-5", true]],
        );
      }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("opens no second pull request on a repeat close-out", () =>
    Effect.gen(function* () {
      const { checkout, land } = yield* project;
      const { work, comments, done } = makeWork();
      const { created, registry } = makeHost();
      yield* land("feat: KEY-6 and KEY-7 land");
      done("KEY-6");
      done("KEY-7");

      assert.strictEqual(
        (yield* closeOut({ cwd: checkout, child: "KEY-7", work, registry })).type,
        "opened",
      );
      // A boot replays the close-out; the other child's close-out may run after it too.
      const again = yield* closeOut({ cwd: checkout, child: "KEY-7", work, registry });
      const sibling = yield* closeOut({ cwd: checkout, child: "KEY-6", work, registry });
      assert.strictEqual(again.type, "already_open");
      assert.strictEqual(sibling.type, "already_open");
      assert.lengthOf(created, 1);
      assert.lengthOf(comments, 1);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("writes a Work note on the parent when the pull request cannot be opened", () =>
    Effect.gen(function* () {
      const { checkout, land } = yield* project;
      const { work, comments, done } = makeWork();
      const { created, registry } = makeHost({ fails: true });
      yield* land("feat: KEY-6 and KEY-7 land");
      done("KEY-6");
      done("KEY-7");

      const outcome = yield* closeOut({ cwd: checkout, child: "KEY-7", work, registry });
      assert.deepStrictEqual(outcome, {
        type: "failed",
        reason: "The host refused the pull request.",
      });
      assert.deepStrictEqual(created, []);
      assert.deepStrictEqual(
        comments.map(({ ref, body }) => [ref.itemId, body]),
        [
          [
            "KEY-5",
            "Factory could not open the pull request for this item's branch now that all its children are done: The host refused the pull request.",
          ],
        ],
      );
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("opens none for a parent branch with no commits its base lacks", () =>
    Effect.gen(function* () {
      const { checkout } = yield* project;
      const { work, comments, done } = makeWork();
      const { created, registry } = makeHost();
      done("KEY-6");
      done("KEY-7");

      const outcome = yield* closeOut({ cwd: checkout, child: "KEY-7", work, registry });
      assert.deepStrictEqual(outcome, {
        type: "skipped",
        reason: "Branch release/KEY-5 has no commits main lacks.",
      });
      assert.deepStrictEqual(created, []);
      assert.deepStrictEqual(comments, []);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("opens none on a project whose remote is not the child pull request's", () =>
    Effect.gen(function* () {
      const { checkout, land } = yield* project;
      const { work, comments, done } = makeWork();
      const { created, registry } = makeHost();
      yield* land("feat: KEY-6 and KEY-7 land");
      done("KEY-6");
      done("KEY-7");

      const outcome = yield* closeOut({
        cwd: checkout,
        child: "KEY-7",
        work,
        registry,
        projectRepository: "someone/fork",
      });
      assert.deepStrictEqual(outcome, {
        type: "skipped",
        reason: "The project's remote is not the one the child's pull request went to.",
      });
      assert.deepStrictEqual(created, []);
      assert.deepStrictEqual(comments, []);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("says in a story's pull request what a merge by hand leaves undone", () =>
    Effect.gen(function* () {
      const { checkout, land } = yield* project;
      const { work, done } = makeWork();
      const { created, registry } = makeHost();
      // KEY-5 is a story under epic KEY-1 here.
      const story = (yield* work.getItem(actor, { ref: refOf("KEY-5") })) as { parent: unknown };
      story.parent = WorkItemId.make("KEY-1");
      yield* land("feat: KEY-6 and KEY-7 land");
      done("KEY-6");
      done("KEY-7");

      yield* closeOut({ cwd: checkout, child: "KEY-7", work, registry });
      assert.include(created[0]?.body, "Merged by hand, nothing more opens.");
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});

/** A remote with `main`, the project's checkout of it and a host clone, under `root/name`. */
const repositoryIn = (root: string, name: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const remote = path.join(root, `${name}.git`);
    const checkout = path.join(root, name);
    const host = path.join(root, `${name}-host`);
    yield* git(root, ["init", "--bare", "-b", "main", remote]);
    yield* git(root, ["clone", "--quiet", remote, host]);
    yield* git(host, ["checkout", "-b", "main"]);
    yield* commit(host, "chore: root");
    yield* git(host, ["push", "--quiet", "origin", "main"]);
    yield* git(root, ["clone", "--quiet", remote, checkout]);
    /** Merges a child's pull request into the epic's branch on the host. */
    const land = (subject: string) =>
      Effect.gen(function* () {
        yield* git(host, ["fetch", "--quiet", "origin"]);
        yield* git(host, ["checkout", "--quiet", "-B", "release/KEY-5", "origin/release/KEY-5"]);
        yield* commit(host, subject);
        yield* git(host, ["push", "--quiet", "origin", "release/KEY-5"]);
      });
    const hasEpicBranch = Effect.map(
      git(root, ["ls-remote", "--heads", remote, "refs/heads/release/KEY-5"]),
      (listed) => listed.length > 0,
    );
    return { name, checkout, land, hasEpicBranch };
  });

/** A host per repository: each checkout's pull requests are its own, at `acme/<folder>`. */
const makeHosts = () => {
  const created: Array<HostedRequest & { readonly cwd: string }> = [];
  const registry = SourceControlProviderRegistry.SourceControlProviderRegistry.of({
    resolve: ({ cwd }: { readonly cwd: string }) =>
      Effect.succeed({
        listChangeRequests: ({ headSelector }: { readonly headSelector: string }) =>
          Effect.sync(() =>
            created.filter((pr) => pr.cwd === cwd && pr.headRefName === headSelector),
          ),
        createChangeRequest: (input: {
          readonly baseRefName: string;
          readonly headSelector: string;
          readonly title: string;
          readonly bodyFile: string;
        }) =>
          Effect.flatMap(FileSystem.FileSystem, (fileSystem) =>
            fileSystem.readFileString(input.bodyFile),
          ).pipe(
            Effect.orDie,
            Effect.map((body) => {
              const number = 40 + created.length;
              created.push({
                cwd,
                number,
                url: `https://github.com/acme/${cwd.slice(cwd.lastIndexOf("/") + 1)}/pull/${number}`,
                baseRefName: input.baseRefName,
                headRefName: input.headSelector,
                title: input.title,
                body,
                draft: false,
              });
            }),
          ),
      }),
  } as unknown as SourceControlProviderRegistry.SourceControlProviderRegistry["Service"]);
  return { created, registry };
};

describe("openParentPullRequest across the repositories of one project", () => {
  it.effect(
    "opens one pull request in each repository the children changed, each naming the others, and one note",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const root = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "fd-factory-parent-pr-several-",
        });
        const alpha = yield* repositoryIn(root, "alpha");
        const beta = yield* repositoryIn(root, "beta");
        const gamma = yield* repositoryIn(root, "gamma");
        const { work, comments, done } = makeWork();
        const { created, registry } = makeHosts();
        const branches = {
          topLevelStart: "default",
          parentBranchPattern: "release/{key}",
        } as const;
        const epic: ParentChainItem = {
          ref: refOf("KEY-5"),
          kind: "jira",
          key: "KEY-5",
          title: "Item KEY-5",
          parent: null,
        };
        const child = (key: string): ParentChainItem => ({
          ...epic,
          ref: refOf(key),
          key,
          title: `Item ${key}`,
          parent: WorkItemId.make("KEY-5"),
        });
        /** A child's work published in `repository`, which makes the epic's branch there. */
        const publish = (key: string, repository: { readonly checkout: string }) =>
          itemWorkBaseRef({
            cwd: repository.checkout,
            branches,
            item: child(key),
            read: () => Effect.succeed(epic),
          });
        const merged: Record<string, Record<string, { number: number; url: string }>> = {
          "KEY-6": {
            [alpha.checkout]: { number: 11, url: "https://github.com/acme/alpha/pull/11" },
          },
          "KEY-7": {
            [alpha.checkout]: { number: 12, url: "https://github.com/acme/alpha/pull/12" },
            [beta.checkout]: { number: 3, url: "https://github.com/acme/beta/pull/3" },
          },
        };
        const closeOutAcross = (key: string) =>
          openParentPullRequest({
            cwd: root,
            repositories: [alpha, beta, gamma].map(({ checkout, name }) => ({
              cwd: checkout,
              name,
            })),
            child: refOf(key),
            childPullRequestUrl: null,
            projectRepository: null,
            branches: { parentBranchPattern: "release/{key}", parentPullRequestDraft: false },
            work,
            actor,
            noteKey: `factory:delivery-${key}`,
            pullRequestOf: (ref, repository) =>
              Effect.succeed(
                repository === undefined ? undefined : merged[ref.itemId]?.[repository],
              ),
          }).pipe(
            Effect.provideService(
              SourceControlProviderRegistry.SourceControlProviderRegistry,
              registry,
            ),
          );

        // KEY-6 changed alpha only.
        yield* publish("KEY-6", alpha);
        yield* alpha.land("feat: KEY-6 lands");
        done("KEY-6");
        assert.strictEqual((yield* closeOutAcross("KEY-6")).type, "skipped");
        assert.isFalse(yield* beta.hasEpicBranch);

        // KEY-7 changed alpha and beta: the last child.
        yield* publish("KEY-7", alpha);
        yield* publish("KEY-7", beta);
        yield* alpha.land("feat: KEY-7 lands in alpha");
        yield* beta.land("feat: KEY-7 lands in beta");
        done("KEY-7");
        const outcome = yield* closeOutAcross("KEY-7");

        assert.strictEqual(outcome.type, "repositories");
        assert.deepStrictEqual(
          outcome.type === "repositories"
            ? outcome.repositories.map(({ name, outcome: each }) => [name, each.type])
            : [],
          [
            ["alpha", "opened"],
            ["beta", "opened"],
            ["gamma", "skipped"],
          ],
        );
        // Two pull requests, from the epic's branch into main, each naming the other repository.
        assert.deepStrictEqual(
          created.map(({ cwd, headRefName, baseRefName }) => [cwd, headRefName, baseRefName]),
          [
            [alpha.checkout, "release/KEY-5", "main"],
            [beta.checkout, "release/KEY-5", "main"],
          ],
        );
        const [inAlpha, inBeta] = created;
        assert.include(inAlpha?.body, "also merges in, with one pull request each: beta.");
        assert.include(inBeta?.body, "also merges in, with one pull request each: alpha.");
        assert.include(
          inAlpha?.body,
          "KEY-6: Item KEY-6 (#11, https://github.com/acme/alpha/pull/11)",
        );
        assert.include(inBeta?.body, "KEY-6: Item KEY-6 (no pull request in this repository)");
        assert.include(inBeta?.body, "KEY-7: Item KEY-7 (#3, https://github.com/acme/beta/pull/3)");
        // One note on the epic links them both.
        assert.lengthOf(comments, 1);
        assert.strictEqual(comments[0]?.ref.itemId, "KEY-5");
        assert.include(comments[0]?.body, `alpha: #${inAlpha?.number} ${inAlpha?.url}`);
        assert.include(comments[0]?.body, `beta: #${inBeta?.number} ${inBeta?.url}`);
        // No child changed gamma: its remote never got the epic's branch.
        assert.isFalse(yield* gamma.hasEpicBranch);

        // A repeat opens nothing more and writes no second note.
        const again = yield* closeOutAcross("KEY-7");
        assert.deepStrictEqual(
          again.type === "repositories"
            ? again.repositories.map(({ outcome: each }) => each.type)
            : [],
          ["already_open", "already_open", "skipped"],
        );
        assert.lengthOf(created, 2);
        assert.lengthOf(comments, 1);
      }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("opens the others and names the repository whose pull request cannot open", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const root = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "fd-factory-parent-pr-several-",
      });
      const alpha = yield* repositoryIn(root, "alpha");
      const beta = yield* repositoryIn(root, "beta");
      const { work, comments, done } = makeWork();
      const { created, registry } = makeHosts();
      const epic: ParentChainItem = {
        ref: refOf("KEY-5"),
        kind: "jira",
        key: "KEY-5",
        title: "Item KEY-5",
        parent: null,
      };
      for (const repository of [alpha, beta]) {
        yield* itemWorkBaseRef({
          cwd: repository.checkout,
          branches: { topLevelStart: "default", parentBranchPattern: "release/{key}" },
          item: { ...epic, ref: refOf("KEY-6"), key: "KEY-6", parent: WorkItemId.make("KEY-5") },
          read: () => Effect.succeed(epic),
        });
        yield* repository.land("feat: KEY-6 and KEY-7 land");
      }
      // alpha's checkout lost the record of the base its epic branch merges into.
      yield* git(alpha.checkout, ["config", "--unset", "branch.release/KEY-5.t3-merge-base"]);
      done("KEY-6");
      done("KEY-7");

      const outcome = yield* openParentPullRequest({
        cwd: root,
        repositories: [alpha, beta].map(({ checkout, name }) => ({ cwd: checkout, name })),
        child: refOf("KEY-7"),
        childPullRequestUrl: null,
        projectRepository: null,
        branches: { parentBranchPattern: "release/{key}", parentPullRequestDraft: false },
        work,
        actor,
        noteKey: "factory:delivery-KEY-7",
        pullRequestOf: () => Effect.undefined,
      }).pipe(
        Effect.provideService(
          SourceControlProviderRegistry.SourceControlProviderRegistry,
          registry,
        ),
      );

      assert.deepStrictEqual(
        outcome.type === "repositories"
          ? outcome.repositories.map(({ name, outcome: each }) => [name, each.type])
          : [],
        [
          ["alpha", "failed"],
          ["beta", "opened"],
        ],
      );
      assert.deepStrictEqual(
        created.map(({ cwd }) => cwd),
        [beta.checkout],
      );
      // beta's names no other, since only it opened.
      assert.notInclude(created[0]?.body, "also merges in");
      assert.lengthOf(comments, 2);
      assert.include(comments[0]?.body, `beta: #${created[0]?.number} ${created[0]?.url}`);
      assert.include(
        comments[1]?.body,
        "in alpha: Branch release/KEY-5 has no recorded base to merge into.",
      );
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});

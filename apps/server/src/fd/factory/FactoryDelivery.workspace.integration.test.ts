import { assert, describe, it } from "@effect/vitest";
import type { FactoryCommand } from "@t3tools/contracts/fd/factory";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as Factory from "./index.ts";
import { git } from "./testkit/gitCommand.ts";
import {
  authorCommits,
  drainFactory,
  drainOrchestration,
  ended,
  runReached,
  type Services,
  stateOf,
  verifyCommands,
  type World,
  withProject,
} from "./testkit/deliveryHarness.ts";

/**
 * Settle, verify, review and their repairs of a delivery in a project folder that holds two
 * repositories, on the server's real stack with core's real task folders. Such a start is refused outside
 * tests, so each case turns it on.
 */

const inWorkspace = <A, E>(
  verifyCommand: FactoryCommand,
  body: (world: World) => Effect.Effect<A, E, Services>,
  limits?: { readonly maxFixRounds?: number },
) =>
  withProject(verifyCommand, body, {
    repositories: { names: ["api", "web"] },
    ...(limits === undefined ? {} : { limits }),
  }).pipe(Effect.provideService(Factory.FactoryService.SeveralRepositoryStartsForTests, true));

const head = (cwd: string) => git(cwd, ["rev-parse", "HEAD"]).pipe(Effect.map((out) => out.trim()));

const realPath = (target: string) =>
  Effect.flatMap(FileSystem.FileSystem, (fileSystem) => fileSystem.realPath(target));

const node = (script: string): FactoryCommand => ({
  executable: process.execPath,
  args: ["-e", script],
});

/** The run the delivery awaits, once it has started. */
const awaitedRun = (world: World, deliveryId: Parameters<typeof stateOf>[0]) =>
  Effect.gen(function* () {
    const { awaiting } = yield* stateOf(deliveryId);
    if (awaiting?.type !== "run") return assert.fail("The delivery awaits no run.");
    assert.strictEqual(yield* runReached(awaiting.runId, ["starting", ...ended]), "starting");
    yield* drainOrchestration;
    const turn =
      world.provider.started.find(({ runId }) => runId === awaiting.runId) ??
      assert.fail("The awaited run's turn did not start.");
    return { runId: awaiting.runId, threadId: awaiting.threadId, text: turn.message.text, turn };
  });

describe("Factory delivery in a workspace of several repositories", () => {
  it.live("settles a commit in one repository, then verifies the workspace once", () =>
    inWorkspace(node("console.log(`verified in ${process.cwd()}`)"), (world) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const author = yield* world.start;
        const api = path.join(author.worktreePath, "api");
        const web = path.join(author.worktreePath, "web");
        yield* authorCommits(api, "feat: add the export endpoint");
        yield* world.endRun(author.runId, "completed");

        const state = yield* stateOf(author.deliveryId);
        // Settled and verified, so it went on to review.
        assert.strictEqual(state.stage, "review");
        assert.strictEqual(state.fixCommitTurns, 0);
        assert.strictEqual(state.receipts.length, 1);
        const receipt = state.receipts[0];
        assert.strictEqual(receipt?.code, 0);
        // Each repository's commit; the receipt's own commit and tree identify the workspace.
        assert.deepStrictEqual(receipt?.repositories, [
          { path: "api", headSha: yield* head(api) },
          { path: "web", headSha: yield* head(web) },
        ]);
        assert.notInclude([yield* head(api), yield* head(web)], receipt?.headSha);

        // Once, in the workspace's project folder.
        const fileSystem = yield* FileSystem.FileSystem;
        const log = yield* fileSystem.readFileString(receipt?.logPath ?? "");
        assert.strictEqual(log.match(/verified in /g)?.length, 1);
        const cwd = log.replace("verified in ", "").trim();
        assert.strictEqual(yield* realPath(cwd), yield* realPath(author.worktreePath));
      }),
    ),
  );

  it.live("sends a fix-commit turn naming the repository with an uncommitted file", () =>
    inWorkspace(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const fileSystem = yield* FileSystem.FileSystem;
        const author = yield* world.start;
        yield* authorCommits(path.join(author.worktreePath, "api"), "feat: add the endpoint");
        yield* fileSystem.writeFileString(
          path.join(author.worktreePath, "web", "draft.ts"),
          "export const draft = 1;\n",
        );
        yield* world.endRun(author.runId, "completed");

        const repairing = yield* stateOf(author.deliveryId);
        assert.strictEqual(repairing.stage, "author");
        assert.strictEqual(repairing.fixCommitTurns, 1);
        assert.deepStrictEqual(repairing.receipts, []);
        const fixCommit = yield* awaitedRun(world, author.deliveryId);
        assert.strictEqual(fixCommit.threadId, author.threadId);
        assert.include(
          fixCommit.text,
          "- In repository web: Worktree has uncommitted or untracked changes.",
        );
        assert.notInclude(fixCommit.text, "In repository api");
      }),
    ),
  );

  it.live("names the repository a commit on another branch is in", () =>
    inWorkspace(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const author = yield* world.start;
        const web = path.join(author.worktreePath, "web");
        yield* authorCommits(path.join(author.worktreePath, "api"), "feat: add the endpoint");
        yield* git(web, ["switch", "--quiet", "-c", "feature/elsewhere"]);
        yield* authorCommits(web, "feat: add the page");
        yield* world.endRun(author.runId, "completed");

        const fixCommit = yield* awaitedRun(world, author.deliveryId);
        assert.include(
          fixCommit.text,
          '- In repository web: Worktree is on branch "feature/elsewhere"; expected',
        );
        assert.notInclude(fixCommit.text, "In repository api");
      }),
    ),
  );

  it.live("asks for a commit when no repository has one", () =>
    inWorkspace(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const author = yield* world.start;
        yield* world.endRun(author.runId, "completed");

        const fixCommit = yield* awaitedRun(world, author.deliveryId);
        assert.include(
          fixCommit.text,
          "- No commit was added since the baseline in any repository.",
        );
      }),
    ),
  );

  it.live.each([
    {
      name: "writes a file into",
      command: node("require('node:fs').writeFileSync('web/verify-output.txt', 'left behind')"),
      refusal: "tree_dirty",
    },
    {
      name: "commits in",
      command: {
        executable: "git",
        args: [
          "-C",
          "web",
          "-c",
          "user.name=Grace Hopper",
          "-c",
          "user.email=grace@example.com",
          "commit",
          "--allow-empty",
          "--no-verify",
          "-m",
          "chore: verify side effect",
        ],
      },
      refusal: "head_changed",
    },
  ] as const)("blocks a verify command that $name the second repository", ({ command, refusal }) =>
    inWorkspace(command, (world) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const author = yield* world.start;
        yield* authorCommits(path.join(author.worktreePath, "api"), "feat: add the endpoint");
        yield* world.endRun(author.runId, "completed");
        yield* drainFactory;

        const state = yield* stateOf(author.deliveryId);
        assert.strictEqual(state.status, "blocked");
        assert.strictEqual(state.stage, "verify");
        assert.deepStrictEqual(state.block, { reason: "receipt_refused", refusals: [refusal] });
        assert.deepStrictEqual(state.receipts, []);
      }),
    ),
  );

  it.live("ends the repairs when verify fails again on the same workspace", () =>
    inWorkspace(
      verifyCommands.fails,
      (world) =>
        Effect.gen(function* () {
          const path = yield* Path.Path;
          const author = yield* world.start;
          const web = path.join(author.worktreePath, "web");
          yield* authorCommits(path.join(author.worktreePath, "api"), "feat: add the endpoint");
          yield* world.endRun(author.runId, "completed");

          // A change in the second repository is a new workspace: another repair round.
          const first = yield* awaitedRun(world, author.deliveryId);
          assert.strictEqual((yield* stateOf(author.deliveryId)).rounds.fix, 1);
          yield* authorCommits(web, "fix: check the page");
          yield* world.endRun(first.runId, "completed");
          const second = yield* awaitedRun(world, author.deliveryId);
          const repairing = yield* stateOf(author.deliveryId);
          assert.strictEqual(repairing.stage, "repair");
          assert.strictEqual(repairing.rounds.fix, 2);
          assert.strictEqual(repairing.receipts.length, 2);

          // Nothing changes anywhere: the same failure on the same workspace ends the repairs.
          yield* world.endRun(second.runId, "completed");
          yield* drainFactory;
          const state = yield* stateOf(author.deliveryId);
          assert.strictEqual(state.status, "blocked");
          assert.deepStrictEqual(state.block, { reason: "repeated_failure", stage: "verify" });
          assert.strictEqual(state.receipts.length, 3);
          assert.strictEqual(state.receipts[2]?.tree, state.receipts[1]?.tree);
          assert.notStrictEqual(state.receipts[1]?.tree, state.receipts[0]?.tree);
        }),
      { maxFixRounds: 3 },
    ),
  );

  it.live(
    "reviews the repositories together, repairs the second one the review names, and passes the fixed workspace",
    () =>
      inWorkspace(verifyCommands.passes, (world) =>
        Effect.gen(function* () {
          const path = yield* Path.Path;
          const author = yield* world.start;
          const api = path.join(author.worktreePath, "api");
          const web = path.join(author.worktreePath, "web");
          const opening = world.provider.started.find(({ runId }) => runId === author.runId);
          assert.include(
            opening?.message.text ?? "",
            "- `api`\n- `web`\nCommit in each repository",
          );

          yield* authorCommits(api, "feat: add the export endpoint");
          yield* world.endRun(author.runId, "completed");

          // The review lists the changed repository with the commit it began at and its head.
          const started = yield* stateOf(author.deliveryId);
          assert.strictEqual(started.stage, "review");
          const began = (name: string) =>
            started.repositories?.find(({ path: repository }) => repository.endsWith(name))
              ?.baseline ?? assert.fail(`No baseline for ${name}.`);
          const firstReview = yield* awaitedRun(world, author.deliveryId);
          assert.include(
            firstReview.text,
            `- \`api\` at \`${api}\`: began at ${began("api")}, head ${yield* head(api)}`,
          );
          assert.include(firstReview.text, "Unchanged: `web`.");
          assert.include(firstReview.text, "whether they fit each other");

          // The review asks for a change in the second repository.
          yield* world.provider.say(
            firstReview.turn,
            `Changes needed.\n\n\`\`\`json\n${JSON.stringify({
              verdict: "changes-required",
              findings: [
                {
                  id: "page-calls-endpoint",
                  severity: "high",
                  required: true,
                  repository: "web",
                  file: "export.ts",
                  line: null,
                  detail:
                    "The page never calls the new endpoint, so the export button does nothing.",
                },
              ],
              acceptance: [
                {
                  criterion: 1,
                  requirement: "The endpoint is committed.",
                  status: "verified",
                  evidence: "The endpoint module is committed.",
                  paths: ["api/export.ts"],
                },
              ],
              missing_evidence: [],
            })}\n\`\`\``,
          );
          yield* world.endRun(firstReview.runId, "completed");

          // The repair on the author's thread names the repository and carries the list.
          const repair = yield* awaitedRun(world, author.deliveryId);
          assert.strictEqual(repair.threadId, author.threadId);
          assert.strictEqual((yield* stateOf(author.deliveryId)).stage, "repair");
          assert.include(
            repair.text,
            "- `page-calls-endpoint` (high, required) at export.ts in repository web: The page never calls the new endpoint",
          );
          assert.include(repair.text, "- `api`\n- `web`\nCommit in each repository");

          yield* authorCommits(web, "fix: call the export endpoint", "export const call = 1;\n");
          yield* world.endRun(repair.runId, "completed");

          // A later round on the reviewer's thread, which passes the fixed workspace.
          const secondReview = yield* awaitedRun(world, author.deliveryId);
          assert.strictEqual(secondReview.threadId, firstReview.threadId);
          assert.include(
            secondReview.text,
            `- \`web\` at \`${web}\`: began at ${began("web")}, head ${yield* head(web)}`,
          );
          yield* world.provider.say(
            secondReview.turn,
            `Passes.\n\n\`\`\`json\n${JSON.stringify({
              verdict: "pass",
              findings: [],
              acceptance: [
                {
                  criterion: 1,
                  requirement: "The page calls the endpoint.",
                  status: "verified",
                  evidence: "The page module calls it.",
                  paths: ["web/export.ts"],
                },
              ],
              missing_evidence: [],
            })}\n\`\`\``,
          );
          yield* world.endRun(secondReview.runId, "completed");
          yield* drainFactory;

          const reviewed = yield* stateOf(author.deliveryId);
          assert.deepStrictEqual(
            reviewed.reviews.map(({ round, summary }) => ({ round, blocking: summary.blocking })),
            [
              { round: 1, blocking: true },
              { round: 2, blocking: false },
            ],
          );
          assert.strictEqual(reviewed.receipts.length, 2);
          assert.notStrictEqual(reviewed.stage, "review");
          assert.notStrictEqual(reviewed.stage, "repair");
        }),
      ),
  );

  it.live(
    "names a repository beside the project folder the same way in every turn, and takes its evidence",
    () =>
      withProject(
        verifyCommands.passes,
        (world) =>
          Effect.gen(function* () {
            const path = yield* Path.Path;
            const author = yield* world.start;
            const api = path.join(author.worktreePath, "api");
            const shared = path.join(author.worktreePath, "..", "shared");
            const opening = world.provider.started.find(({ runId }) => runId === author.runId);
            assert.include(opening?.message.text ?? "", "- `api`\n- `shared` at `../shared`\n");

            yield* authorCommits(api, "feat: add the export endpoint");
            yield* authorCommits(shared, "feat: share the export format");
            yield* world.endRun(author.runId, "completed");

            const firstReview = yield* awaitedRun(world, author.deliveryId);
            assert.match(
              firstReview.text,
              /\n- `shared` at `[^`]+\/shared`: began at [0-9a-f]{40}/,
            );
            const review = (verdict: string, findings: ReadonlyArray<unknown>) =>
              `Reviewed.\n\n\`\`\`json\n${JSON.stringify({
                verdict,
                findings,
                acceptance: [
                  {
                    criterion: 1,
                    requirement: "The shared format is committed.",
                    status: "verified",
                    evidence: "The shared module is committed.",
                    paths: ["shared/export.ts"],
                  },
                ],
                missing_evidence: [],
              })}\n\`\`\``;
            yield* world.provider.say(
              firstReview.turn,
              review("changes-required", [
                {
                  id: "format-version",
                  severity: "high",
                  required: true,
                  repository: "shared",
                  file: "export.ts",
                  line: null,
                  detail: "The format has no version, so the endpoint cannot tell old rows apart.",
                },
              ]),
            );
            yield* world.endRun(firstReview.runId, "completed");

            // Accepted, its evidence found in the repository beside the project folder.
            const repair = yield* awaitedRun(world, author.deliveryId);
            assert.strictEqual(repair.threadId, author.threadId);
            assert.include(repair.text, "at export.ts in repository shared:");
            assert.include(repair.text, "- `shared` at `../shared`\n");

            yield* authorCommits(shared, "fix: version the format", "export const version = 1;\n");
            yield* world.endRun(repair.runId, "completed");
            const secondReview = yield* awaitedRun(world, author.deliveryId);
            yield* world.provider.say(secondReview.turn, review("pass", []));
            yield* world.endRun(secondReview.runId, "completed");
            yield* drainFactory;

            const reviewed = yield* stateOf(author.deliveryId);
            assert.deepStrictEqual(
              reviewed.reviews.map(({ round, summary }) => ({ round, blocking: summary.blocking })),
              [
                { round: 1, blocking: true },
                { round: 2, blocking: false },
              ],
            );
          }),
        { repositories: { names: ["api"], beside: ["shared"] } },
      ).pipe(Effect.provideService(Factory.FactoryService.SeveralRepositoryStartsForTests, true)),
  );
});

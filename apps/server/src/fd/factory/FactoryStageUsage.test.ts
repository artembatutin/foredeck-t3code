import { assert, describe, expect, it } from "@effect/vitest";
import type { RunId } from "@t3tools/contracts/baseSchemas";
import type { FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as FactoryService from "./FactoryService.ts";
import { toFactoryDelivery } from "./snapshot.ts";
import {
  authorCommits,
  drainOrchestration,
  ended,
  runReached,
  stateOf,
  verifyCommands,
  withProject,
  type World,
} from "./testkit/deliveryHarness.ts";

const used = (
  input: number,
  cached: number,
  output: number,
  context: number,
  updatedAt = "2026-12-07T10:00:00.000Z",
) => ({
  tokenUsage: { usedTokens: context, updatedAt },
  turnTokenUsage: {
    usageStatus: "complete" as const,
    usageScope: "main_agent" as const,
    hasSubagents: false,
    inputTokens: input,
    cachedInputTokens: cached,
    outputTokens: output,
  },
});

const passingReview = `Reviewed.\n\n\`\`\`json\n${JSON.stringify({
  verdict: "pass",
  findings: [],
  acceptance: [
    {
      criterion: 1,
      requirement: "The export module is committed.",
      status: "verified",
      evidence: "The export module is committed.",
      paths: ["export.ts"],
    },
  ],
  missing_evidence: [],
})}\n\`\`\``;

/** The delivery's attempts as one client read gets them: stage, attempt and usage. */
const usageForClient = (deliveryId: FactoryDeliveryId) =>
  Effect.flatMap(FactoryService.FactoryService, (service) => service.getForClient(deliveryId)).pipe(
    Effect.orDie,
    Effect.map((delivery) =>
      toFactoryDelivery(Option.getOrThrow(delivery)).stageRuns.map(({ stage, attempt, usage }) => ({
        stage,
        attempt,
        ...(usage === undefined ? {} : { usage }),
      })),
    ),
  );

/** The provider turn that started `runId`, once core started it. */
const turnOf = (world: World, runId: RunId) =>
  Effect.gen(function* () {
    assert.strictEqual(yield* runReached(runId, ["starting", ...ended]), "starting");
    yield* drainOrchestration;
    const turn = world.provider.started.find((candidate) => candidate.runId === runId);
    if (turn === undefined) return assert.fail(`No provider turn started run ${runId}.`);
    return turn;
  });

describe("a delivery's stage usage", () => {
  it.live("sums a stage run's provider turns and keeps the higher context", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const author = yield* world.start;
        const turn = yield* turnOf(world, author.runId);
        yield* world.provider.reportTurns(turn, [
          used(1_000_000, 980_000, 8_000, 120_000),
          used(5_000_000, 4_900_000, 15_000, 91_000),
        ]);
        yield* authorCommits(author.worktreePath, "feat: add the export button");
        assert.strictEqual(yield* world.endRun(author.runId, "completed"), "completed");

        expect(yield* usageForClient(author.deliveryId)).toEqual([
          {
            stage: "author",
            attempt: 1,
            usage: {
              inputTokens: 6_000_000,
              cachedInputTokens: 5_880_000,
              outputTokens: 23_000,
              peakContextTokens: 120_000,
            },
          },
          // Verify runs no thread; the reviewer's turn has reported nothing yet.
          { stage: "verify", attempt: 1 },
          { stage: "review", attempt: 1 },
        ]);
      }),
    ),
  );

  it.live("counts only a repair run's own turns on the author's thread", () =>
    withProject(
      verifyCommands.fails,
      (world) =>
        Effect.gen(function* () {
          const author = yield* world.start;
          yield* world.provider.reportTurns(yield* turnOf(world, author.runId), [
            used(2_000_000, 1_900_000, 10_000, 200_000),
          ]);
          yield* authorCommits(author.worktreePath, "feat: add the export button");
          yield* world.endRun(author.runId, "completed");

          const repairing = yield* stateOf(author.deliveryId);
          const { awaiting } = repairing;
          assert.strictEqual(repairing.stage, "repair");
          if (awaiting?.type !== "run") return assert.fail("No repair turn started.");
          assert.strictEqual(awaiting.threadId, author.threadId);
          yield* world.provider.reportTurns(yield* turnOf(world, awaiting.runId), [
            used(300_000, 250_000, 4_000, 210_000),
          ]);
          yield* authorCommits(
            author.worktreePath,
            "fix: make the check pass",
            "export const y = 2;\n",
          );
          yield* world.endRun(awaiting.runId, "completed");

          expect(yield* usageForClient(author.deliveryId)).toEqual([
            {
              stage: "author",
              attempt: 1,
              usage: {
                inputTokens: 2_000_000,
                cachedInputTokens: 1_900_000,
                outputTokens: 10_000,
                peakContextTokens: 200_000,
              },
            },
            { stage: "verify", attempt: 1 },
            {
              stage: "repair",
              attempt: 1,
              usage: {
                inputTokens: 300_000,
                cachedInputTokens: 250_000,
                outputTokens: 4_000,
                peakContextTokens: 210_000,
              },
            },
            { stage: "verify", attempt: 2 },
          ]);
        }),
      { limits: { maxFixRounds: 1 } },
    ),
  );

  it.live("reports no usage for a run whose provider reports it unavailable", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const author = yield* world.start;
        yield* world.provider.reportTurns(yield* turnOf(world, author.runId), [
          {
            turnTokenUsage: {
              usageStatus: "unavailable",
              usageScope: "main_agent",
              hasSubagents: false,
            },
          },
        ]);
        yield* authorCommits(author.worktreePath, "feat: add the export button");
        yield* world.endRun(author.runId, "completed");
        // The reviewer's provider reports usage, so only the author's run reads as none.
        const { awaiting } = yield* stateOf(author.deliveryId);
        if (awaiting?.type !== "run") return assert.fail("The reviewer launch recorded no run.");
        const reviewer = yield* turnOf(world, awaiting.runId);
        yield* world.provider.reportTurns(reviewer, [used(1_200_000, 1_100_000, 9_000, 94_000)]);
        yield* world.provider.say(reviewer, passingReview);
        yield* world.endRun(awaiting.runId, "completed");

        expect(yield* usageForClient(author.deliveryId)).toEqual([
          { stage: "author", attempt: 1 },
          { stage: "verify", attempt: 1 },
          {
            stage: "review",
            attempt: 1,
            usage: {
              inputTokens: 1_200_000,
              cachedInputTokens: 1_100_000,
              outputTokens: 9_000,
              peakContextTokens: 94_000,
            },
          },
          { stage: "record", attempt: 1 },
          { stage: "pr", attempt: 1 },
        ]);
      }),
    ),
  );
});

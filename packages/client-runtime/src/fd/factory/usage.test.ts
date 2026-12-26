import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  type FactoryDelivery,
  FactoryDeliveryId,
  type FactoryStageRunSummary,
  type FactoryStageRunUsage,
} from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";

import { factoryDeliveryView } from "./section.ts";
import {
  factoryTokenCount,
  factoryUsageLine,
  factoryUsageTotal,
  factoryUsageView,
  factoryWithStageUsage,
} from "./usage.ts";

const usage = (
  inputTokens: number,
  cachedInputTokens: number,
  outputTokens: number,
  peakContextTokens?: number,
): FactoryStageRunUsage => ({
  inputTokens,
  cachedInputTokens,
  outputTokens,
  ...(peakContextTokens === undefined ? {} : { peakContextTokens }),
});

describe("factoryTokenCount", () => {
  it.each([
    [0, "0"],
    [999, "999"],
    [1_000, "1.0k"],
    [1_234, "1.2k"],
    [9_960, "10k"],
    [23_000, "23k"],
    [122_400, "122k"],
    [999_499, "999k"],
    [999_500, "1.0M"],
    [6_000_000, "6.0M"],
    [41_000_000, "41M"],
  ])("reads %d tokens as %s", (tokens, text) => {
    expect(factoryTokenCount(tokens)).toBe(text);
  });
});

describe("factoryUsageLine", () => {
  it("says input, the cached share and output, short", () => {
    expect(factoryUsageLine(usage(6_000_000, 5_880_000, 23_000))).toBe(
      "6.0M in · 98% cached · 23k out",
    );
    expect(factoryUsageLine(usage(1_200, 0, 999))).toBe("1.2k in · 0% cached · 999 out");
  });

  it("rounds the cached share to a whole percent", () => {
    expect(factoryUsageLine(usage(3_000, 2_000, 10))).toBe("3.0k in · 67% cached · 10 out");
  });

  it("leaves out the cached share when there was no input", () => {
    expect(factoryUsageLine(usage(0, 0, 500))).toBe("0 in · 500 out");
  });
});

describe("factoryUsageTotal", () => {
  it("sums every stage with usage and keeps the highest context", () => {
    expect(
      factoryUsageTotal([
        { usage: usage(6_000_000, 5_880_000, 23_000, 230_000) },
        {},
        { usage: usage(1_200_000, 1_100_000, 9_000, 347_000) },
        { usage: usage(300_000, 250_000, 4_000) },
      ]),
    ).toEqual(usage(7_500_000, 7_230_000, 36_000, 347_000));
  });

  it("has no total when no stage has usage", () => {
    expect(factoryUsageTotal([{}, {}])).toBeUndefined();
    expect(factoryUsageView([])).toBeNull();
  });

  it("has no highest context when no stage reported one", () => {
    expect(factoryUsageView([{ usage: usage(2_000, 1_000, 10) }])).toEqual({
      line: "2.0k in · 50% cached · 10 out",
      peakContext: undefined,
    });
  });
});

describe("a delivery's usage in its stage history and Details", () => {
  const sourceId = WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4");
  const itemRef = { sourceId, itemId: WorkItemId.make("fd-7k3qa2") };
  const run = (
    stage: FactoryStageRunSummary["stage"],
    attempt: number,
    minute: number,
    runUsage?: FactoryStageRunUsage,
  ): FactoryStageRunSummary => ({
    stage,
    attempt,
    outcome: "passed",
    startedAt: `2026-10-21T09:${String(minute).padStart(2, "0")}:00.000Z`,
    finishedAt: `2026-10-21T09:${String(minute + 5).padStart(2, "0")}:00.000Z`,
    ...(runUsage === undefined ? {} : { usage: runUsage }),
  });
  const delivered = (stageRuns: ReadonlyArray<FactoryStageRunSummary>): FactoryDelivery => ({
    deliveryId: FactoryDeliveryId.make("d1"),
    projectId: ProjectId.make("p1"),
    itemRef,
    childIds: [],
    status: "running",
    rounds: { fix: 0, review: 0 },
    threads: {},
    receipts: [],
    reviews: [],
    stageRuns,
    createdAt: "2026-10-21T09:00:00.000Z",
    updatedAt: "2026-10-21T09:00:00.000Z",
  });
  const viewOf = (stageRuns: ReadonlyArray<FactoryStageRunSummary>) =>
    factoryDeliveryView({
      environmentId: EnvironmentId.make("env-1"),
      itemRef,
      supported: true,
      connected: true,
      deliveries: [delivered(stageRuns)],
      permitted: { stop: true, resume: true, cancel: true },
    });

  it("puts each stage's usage on its line and the total in Details", () => {
    const view = viewOf([
      run("author", 1, 0, usage(6_000_000, 5_880_000, 23_000, 230_000)),
      run("verify", 1, 10),
      run("repair", 1, 20, usage(300_000, 250_000, 4_000, 240_000)),
      run("verify", 2, 30),
      run("review", 1, 40, usage(1_200_000, 1_100_000, 9_000, 94_000)),
    ]);
    expect(view?.history.map(({ title, usage: line }) => [title, line])).toEqual([
      ["Author", "6.0M in · 98% cached · 23k out"],
      // The verify line folds the repair between its attempts, so it says what that used.
      ["Verify", "300k in · 83% cached · 4.0k out"],
      ["Review 1", "1.2M in · 92% cached · 9.0k out"],
    ]);
    expect(view?.history[1]?.attempts.map(({ stage, usage: line }) => [stage, line])).toEqual([
      ["Verify", undefined],
      ["Repair", "300k in · 83% cached · 4.0k out"],
      ["Verify", undefined],
    ]);
    expect(view?.usage).toEqual({ line: "7.5M in · 96% cached · 36k out", peakContext: "240k" });
  });

  it("gives a listed delivery the usage its own read carries, by stage and attempt", () => {
    const authorUsage = usage(6_000_000, 5_880_000, 23_000, 230_000);
    const listed = [delivered([run("author", 1, 0), run("verify", 1, 10)])];
    const other = { ...delivered([run("author", 1, 0)]), deliveryId: FactoryDeliveryId.make("d2") };
    const read = delivered([run("author", 1, 0, authorUsage), run("verify", 1, 10)]);
    const merged = factoryWithStageUsage([...listed, other], read);
    expect(merged?.[0]?.stageRuns.map((entry) => entry.usage)).toEqual([authorUsage, undefined]);
    expect(merged?.[1]).toBe(other);
    expect(factoryWithStageUsage(listed, null)).toBe(listed);
    expect(factoryWithStageUsage(null, read)).toBeNull();
  });

  it("adds nothing to a stage without usage, nor Details when no stage has any", () => {
    const view = viewOf([run("author", 1, 0), run("verify", 1, 10)]);
    expect(view?.history.map(({ usage: line }) => line)).toEqual([undefined, undefined]);
    expect(view?.usage).toBeNull();
  });
});

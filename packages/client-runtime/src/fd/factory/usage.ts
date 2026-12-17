import type {
  FactoryDelivery,
  FactoryStageRunSummary,
  FactoryStageRunUsage,
} from "@t3tools/contracts/fd/factory";
import { mFallback, msg, type M } from "gt-i18n";

/** Below ten of a unit a count keeps one decimal; from ten on it is whole. */
const scaled = (value: number, unit: string) =>
  value < 9.95 ? `${value.toFixed(1)}${unit}` : `${Math.round(value)}${unit}`;

/** A token count, short: 999, 1.2k, 23k, 6.0M, 41M. */
export const factoryTokenCount = (tokens: number): string => {
  if (tokens < 1000) return String(Math.round(tokens));
  const thousands = tokens / 1000;
  if (thousands < 999.5) return scaled(thousands, "k");
  return scaled(tokens / 1_000_000, "M");
};

/** The share of input read from the prompt cache, as a whole percent; undefined with no input. */
const cachedPercent = ({ inputTokens, cachedInputTokens }: FactoryStageRunUsage) =>
  inputTokens === 0 ? undefined : Math.round((cachedInputTokens / inputTokens) * 100);

/** What turns used, one short count each, for a list that gives each its own column. */
export interface FactoryTokenCounts {
  readonly input: string;
  /** The share of the input read from the prompt cache, "94%"; undefined with no input. */
  readonly cached: string | undefined;
  readonly output: string;
}

export const factoryTokenCounts = (usage: FactoryStageRunUsage): FactoryTokenCounts => {
  const percent = cachedPercent(usage);
  return {
    input: factoryTokenCount(usage.inputTokens),
    cached: percent === undefined ? undefined : `${percent}%`,
    output: factoryTokenCount(usage.outputTokens),
  };
};

/** What a stage's turns used, short: "6.0M in · 98% cached · 23k out". */
export const factoryUsageLine = (usage: FactoryStageRunUsage, resolve: M = mFallback): string => {
  const input = factoryTokenCount(usage.inputTokens);
  const output = factoryTokenCount(usage.outputTokens);
  const percent = cachedPercent(usage);
  return percent === undefined
    ? resolve(msg({ context: "tokens a delivery stage used" })`${{ input }} in · ${{ output }} out`)
    : resolve(
        msg({
          context: "tokens a delivery stage used",
        })`${{ input }} in · ${{ percent }}% cached · ${{ output }} out`,
      );
};

/**
 * The usage of every attempt that has one, summed, with the highest context any reached;
 * undefined when none has usage.
 */
export const factoryUsageTotal = (
  runs: ReadonlyArray<{ readonly usage?: FactoryStageRunUsage | undefined }>,
): FactoryStageRunUsage | undefined => {
  let total: FactoryStageRunUsage | undefined;
  for (const { usage } of runs) {
    if (usage === undefined) continue;
    const peak = [total?.peakContextTokens, usage.peakContextTokens].filter(
      (tokens): tokens is number => tokens !== undefined,
    );
    total = {
      inputTokens: (total?.inputTokens ?? 0) + usage.inputTokens,
      cachedInputTokens: (total?.cachedInputTokens ?? 0) + usage.cachedInputTokens,
      outputTokens: (total?.outputTokens ?? 0) + usage.outputTokens,
      ...(peak.length === 0 ? {} : { peakContextTokens: Math.max(...peak) }),
    };
  }
  return total;
};

/** A delivery's usage in its Details: one line for all its stages and the highest context. */
export interface FactoryUsageView {
  readonly line: string;
  /** The highest context any stage reached; undefined when none reported it. */
  readonly peakContext: string | undefined;
}

/** The usage of a delivery's attempts as its Details shows it; null when none has usage. */
export const factoryUsageView = (
  runs: ReadonlyArray<Pick<FactoryStageRunSummary, "usage">>,
  resolve: M = mFallback,
): FactoryUsageView | null => {
  const total = factoryUsageTotal(runs);
  if (total === undefined) return null;
  return {
    line: factoryUsageLine(total, resolve),
    peakContext:
      total.peakContextTokens === undefined
        ? undefined
        : factoryTokenCount(total.peakContextTokens),
  };
};

/**
 * A listing carries no usage; the one delivery's own read does. Gives the listed delivery that
 * read is of the usage of each attempt the read holds, matched by stage and attempt number.
 */
export const factoryWithStageUsage = <D extends Pick<FactoryDelivery, "deliveryId" | "stageRuns">>(
  deliveries: ReadonlyArray<D> | null,
  read: Pick<FactoryDelivery, "deliveryId" | "stageRuns"> | null | undefined,
): ReadonlyArray<D> | null => {
  if (deliveries === null || read === null || read === undefined) return deliveries;
  const usage = new Map(
    read.stageRuns.flatMap((run) =>
      run.usage === undefined ? [] : [[`${run.stage}:${run.attempt}`, run.usage] as const],
    ),
  );
  if (usage.size === 0) return deliveries;
  return deliveries.map((delivery) =>
    delivery.deliveryId !== read.deliveryId
      ? delivery
      : {
          ...delivery,
          stageRuns: delivery.stageRuns.map((run) => {
            const found = run.usage ?? usage.get(`${run.stage}:${run.attempt}`);
            return found === undefined ? run : { ...run, usage: found };
          }),
        },
  );
};

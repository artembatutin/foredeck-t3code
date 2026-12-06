import type { FactoryProjectSettings } from "@t3tools/contracts/fd/factory";

/** The second way the New item dialog finishes: none, created queued, or created and delivered. */
export type FactoryCreateFinish = "none" | "queue" | "deliver";

/**
 * Which finish the New item dialog offers. Queue where the project's pipeline starts by itself and
 * the source takes labels, since the queue label is how it waits for that start; otherwise
 * deliver where the session may start a delivery on the connected destination. Nothing until the
 * project's settings are read, so the offer does not change under the pointer.
 */
export const factoryCreateFinish = (input: {
  readonly supported: boolean;
  readonly connected: boolean;
  /** Whether this session holds the start grant on the destination. */
  readonly startPermitted: boolean;
  /** Whether the source the item is created in takes labels. */
  readonly labelsAllowed: boolean;
  /** The project's settings; null or undefined until they load. */
  readonly settings: Pick<FactoryProjectSettings, "pipeline"> | null | undefined;
}): FactoryCreateFinish => {
  const { settings } = input;
  if (!input.supported || !input.connected || settings === null || settings === undefined) {
    return "none";
  }
  if (settings.pipeline.start === "automatic" && input.labelsAllowed) return "queue";
  return input.startPermitted ? "deliver" : "none";
};

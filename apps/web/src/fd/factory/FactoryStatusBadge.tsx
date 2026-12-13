import type {
  FactoryOutcomeTone,
  FactoryStatusPresentation,
  FactoryStatusTone,
} from "@t3tools/client-runtime/fd/factory";

import { FdToneBadge, type FdTone } from "../list-rows";

export const FACTORY_STATUS_TONE = {
  yours: "attention",
  working: "active",
  idle: "neutral",
  finished: "success",
} as const satisfies Record<FactoryStatusTone, FdTone>;

/** An ended delivery's outcome, in the same tones as its status. */
export const FACTORY_OUTCOME_TONE = {
  success: "success",
  error: "danger",
  warning: "attention",
  active: "active",
  neutral: "neutral",
} as const satisfies Record<FactoryOutcomeTone, FdTone>;

/** A delivery's status word in its tone, the same on every surface. */
export function FactoryStatusBadge({
  presentation,
}: {
  readonly presentation: Pick<FactoryStatusPresentation, "word" | "tone">;
}) {
  return (
    <FdToneBadge tone={FACTORY_STATUS_TONE[presentation.tone]}>{presentation.word}</FdToneBadge>
  );
}

import type { FactoryStatusPresentation } from "@t3tools/client-runtime/fd/factory";

/** The delivery's word for a thread, as `factoryThreadStatus` gives it. */
export type FactoryThreadSignal = Pick<FactoryStatusPresentation, "word" | "tone">;

/** A row status in the shape the mobile thread row draws. */
export interface FactoryRowStatusLabel {
  readonly label: string;
  readonly icon: "exclamationmark.circle" | "circle.dashed.inset.filled";
  readonly className: string;
  readonly iconTintClassName: string;
}

/**
 * What a thread row's status says: the delivery's word in place of the thread's own Waiting or Done
 * (or no status at all), the owner's move in the warning tone and a stage muted; the row's own
 * status otherwise, since Working, Approval or Failed say more about the thread itself.
 */
export function factoryThreadRowStatus<Own>(
  status: string,
  signal: FactoryThreadSignal | null,
  own: Own | undefined,
): Own | FactoryRowStatusLabel | undefined {
  if (signal === null || (status !== "waiting" && status !== "ready")) return own;
  return signal.tone === "yours"
    ? {
        label: signal.word,
        icon: "exclamationmark.circle",
        className: "text-warning-foreground",
        iconTintClassName: "accent-warning-foreground",
      }
    : {
        label: signal.word,
        icon: "circle.dashed.inset.filled",
        className: "text-foreground-muted",
        iconTintClassName: "accent-foreground-muted",
      };
}

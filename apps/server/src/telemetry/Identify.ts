import * as Schema from "effect/Schema";

/** Who an install belongs to. `device` is a client device that connected. */
export const TelemetryOwnerSource = Schema.Literals(["device"]);
export type TelemetryOwnerSource = typeof TelemetryOwnerSource.Type;

export interface TelemetryOwner {
  readonly source: TelemetryOwnerSource;
  /** `hashTelemetryId` of the source's raw id. */
  readonly ownerId: string;
}

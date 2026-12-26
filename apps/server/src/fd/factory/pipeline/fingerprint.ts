// oxlint-disable-next-line effecttsgo/node-builtin-import -- a synchronous hash keeps this a pure function.
import * as NodeCrypto from "node:crypto";

/** What failed, for its fingerprint: the repair stage that failed, and the tree it judged. */
export interface FactoryFailure {
  readonly stage: "verify" | "review";
  readonly tree: string;
}

/**
 * A hash of the stage and the tree it failed on, so the engine stops a repair loop when a stage
 * fails again on the same tree. The failure's text is left out on purpose: timings and reworded
 * findings differ every run. Older persisted fingerprints hashed text too and never equal these.
 */
export const failureFingerprint = (failure: FactoryFailure): string =>
  NodeCrypto.createHash("sha256")
    .update(JSON.stringify(["failure-v2", failure.stage, failure.tree]))
    .digest("hex");

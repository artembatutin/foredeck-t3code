/**
 * DesktopUpdatePolicy - what the administrator's managed policy allows the desktop updater to do.
 * Foredeck reads no policy for it: its desktop never checks for updates (see fd/updates), so only
 * tests of the dormant upstream updater provide one.
 *
 * @module DesktopUpdatePolicy
 */
import type { ManagedUpdatesMode } from "@t3tools/contracts/managedPolicy";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";

export interface UpdatePolicy {
  readonly mode: ManagedUpdatesMode;
  readonly feedUrl: string | undefined;
  readonly allowNightly: boolean;
  /** Why the updater is restricted, shown in place of update actions; `null` when unmanaged. */
  readonly message: string | null;
}

export class DesktopUpdatePolicy extends Context.Service<DesktopUpdatePolicy, UpdatePolicy>()(
  "@t3tools/desktop/updates/DesktopUpdatePolicy",
) {}

export const unmanagedUpdatePolicy: UpdatePolicy = {
  mode: "auto",
  feedUrl: undefined,
  allowNightly: true,
  message: null,
};

export const layerTest = (policy: UpdatePolicy = unmanagedUpdatePolicy) =>
  Layer.succeed(DesktopUpdatePolicy, policy);

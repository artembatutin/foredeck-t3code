import { msg } from "gt-i18n";
import { normalizeSecureRelayUrl } from "@t3tools/shared/relayUrl";

import { ConnectionBlockedError } from "../../connection/model.ts";
import { translatableDetail } from "../../errors/translatable.ts";

/**
 * A client built without a relay can never connect through T3 Connect, so a missing sign-in is
 * final rather than still loading. Machines saved through T3 Connect must be paired again.
 */
export function noRelayConnectionError(relayUrl: string): ConnectionBlockedError | null {
  if (normalizeSecureRelayUrl(relayUrl) !== null) {
    return null;
  }
  return new ConnectionBlockedError({
    reason: "configuration",
    ...translatableDetail(
      msg(
        "This machine was added through T3 Connect, which this app does not use. Remove it in Settings → Environments, then pair the machine with a link or QR code.",
      ),
    ),
  });
}

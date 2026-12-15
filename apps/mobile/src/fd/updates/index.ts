import { msg } from "gt-react-native";

import { m } from "../../i18n/messages";

/** Foredeck asks no release source about T3 Code versions; it is updated by reinstalling. */
export function environmentUpdatesNotice() {
  return m(
    msg(
      "Foredeck does not check for or download updates. Update it by reinstalling from its own repository.",
    ),
  );
}

/** Stands in for upstream's release lookup, which fetches upstream's GitHub releases. */
export async function findEnvironmentUpdate(
  _currentVersion: string,
  _signal: AbortSignal,
): Promise<string | null> {
  throw new Error(environmentUpdatesNotice());
}

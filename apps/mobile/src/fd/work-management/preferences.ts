import {
  readWorkListPreferences,
  type WorkListPreferences,
  writeWorkListPreferences,
} from "@t3tools/client-runtime/fd/work-management";
import * as SecureStore from "expo-secure-store";

const KEY = "foredeck.work.list-preferences.v1";

/** The Work list's remembered view, assignee filter and project; All when none is stored or readable. */
export function loadWorkListPreferences(): WorkListPreferences {
  try {
    return readWorkListPreferences(SecureStore.getItem(KEY), "all");
  } catch {
    return readWorkListPreferences(null, "all");
  }
}

export function saveWorkListPreferences(preferences: WorkListPreferences): void {
  try {
    SecureStore.setItem(KEY, writeWorkListPreferences(preferences));
  } catch {
    // Remembering the filter is a convenience; the list still works without it.
  }
}

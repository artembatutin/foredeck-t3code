import { msg } from "gt-i18n";

export const OPTIONAL_NAVIGATION_ENTRIES = ["pullRequests", "usage"] as const;

export const NAVIGATION_ENTRY_LABELS = {
  pullRequests: msg("Pull requests"),
  usage: msg("Usage"),
};

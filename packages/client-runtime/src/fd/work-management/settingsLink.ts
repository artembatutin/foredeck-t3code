import { mFallback, msg, type M } from "gt-i18n";

/** The settings sections Work and Factory link into, each named on its link. */
export type WorkSettingsLinkSection = "project" | "work-sources" | "factory" | "factory-verify";

/** Each link's whole label, so a locale can order "Open <section> settings" its own way. */
export const WORK_SETTINGS_LINK_TEXT = {
  project: msg("Open project settings"),
  "work-sources": msg("Open Work sources settings"),
  factory: msg("Open Factory settings"),
  "factory-verify": msg("Open verify settings"),
} satisfies Record<WorkSettingsLinkSection, string>;

/** The label of a link into settings: "Open <section> settings" for the section it lands on. */
export const workSettingsLinkLabel = (section: WorkSettingsLinkSection, resolve: M = mFallback) =>
  resolve(WORK_SETTINGS_LINK_TEXT[section]);

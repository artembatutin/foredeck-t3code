import { describe, expect, it } from "vite-plus/test";

import de from "../../i18n/translations/de.json";
import en from "../../i18n/translations/en.json";
import es from "../../i18n/translations/es.json";
import fr from "../../i18n/translations/fr.json";
import ja from "../../i18n/translations/ja.json";
import ko from "../../i18n/translations/ko.json";
import pl from "../../i18n/translations/pl.json";
import ptBR from "../../i18n/translations/pt-BR.json";
import ru from "../../i18n/translations/ru.json";
import sv from "../../i18n/translations/sv.json";
import zh from "../../i18n/translations/zh.json";

/** The proposed-items row and sheet's own copy, by catalog key. */
const PROPOSAL_KEYS = [
  "f6128310f69fd6a8",
  "c18368d12f7b5977",
  "b52b9c9c690afaed",
  "d2df0b48fc2124ca",
  "dfc739262dfad39b",
  "4dd0d78fcf49bab5",
  "b18bd712997cc051",
  "ca9b80bdbea739f3",
  "3ad77d35853906b1",
  "c49541086c642e21",
  "e14cba18897f41a0",
  "862baa0fb0309910",
  "91f2f91faffca881",
  "d07134a12b49ea20",
  "3073ba17f0224162",
  "e0ca9a7cda488337",
] as const;

/** Keys that read the same as English in a locale, as the fork allowlist records them. */
const SAME_AS_ENGLISH: Record<string, ReadonlyArray<string>> = {
  fr: ["91f2f91faffca881"],
  "pt-BR": ["d07134a12b49ea20"],
};

const LOCALES: Record<string, Record<string, unknown>> = {
  de,
  es,
  fr,
  ja,
  ko,
  pl,
  "pt-BR": ptBR,
  ru,
  sv,
  zh,
};
const english: Record<string, unknown> = en;

describe("the proposed-items copy", () => {
  it("is in the English catalog", () => {
    expect(PROPOSAL_KEYS.filter((key) => !(key in english))).toEqual([]);
  });

  it.each(Object.entries(LOCALES))("is translated in %s", (locale, catalog) => {
    const allowed = SAME_AS_ENGLISH[locale] ?? [];
    const untranslated = PROPOSAL_KEYS.filter(
      (key) =>
        !allowed.includes(key) && JSON.stringify(catalog[key]) === JSON.stringify(english[key]),
    );
    expect(untranslated).toEqual([]);
  });

  it("keeps each translation's placeholders", () => {
    const placeholders = (value: unknown) =>
      Array.isArray(value)
        ? value
            .filter((part): part is [string] => Array.isArray(part))
            .map(([name]) => name)
            .toSorted()
        : [];
    for (const [locale, catalog] of Object.entries(LOCALES)) {
      for (const key of PROPOSAL_KEYS) {
        expect([locale, key, placeholders(catalog[key])]).toEqual([
          locale,
          key,
          placeholders(english[key]),
        ]);
      }
    }
  });
});

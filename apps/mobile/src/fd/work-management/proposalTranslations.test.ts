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

/**
 * The proposed-items row and sheet's own copy, by catalog key. Fork copy stays English
 * and a reworded sentence gets a new key, so only keys still in the catalog are checked.
 */
const PROPOSAL_KEYS = [
  "f6128310f69fd6a8",
  "c18368d12f7b5977",
  "b52b9c9c690afaed",
  "d2df0b48fc2124ca",
  "dfc739262dfad39b",
  "76c9bf4e593ec3cc",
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

const placeholders = (value: unknown) =>
  Array.isArray(value)
    ? value
        .filter((part): part is [string] => Array.isArray(part))
        .map(([name]) => name)
        .toSorted()
    : [];

const placeholderMismatches = (
  keys: ReadonlyArray<string>,
  source: Record<string, unknown>,
  locales: Record<string, Record<string, unknown>>,
) =>
  Object.entries(locales).flatMap(([locale, catalog]) =>
    keys
      .filter((key) => key in source)
      .filter(
        (key) =>
          JSON.stringify(placeholders(catalog[key])) !== JSON.stringify(placeholders(source[key])),
      )
      .map((key) => `${locale} ${key}`),
  );

describe("the proposed-items copy", () => {
  it("keeps each translation's placeholders", () => {
    expect(placeholderMismatches(PROPOSAL_KEYS, english, LOCALES)).toEqual([]);
  });

  it("fails when a translation drops a placeholder", () => {
    const source = { a: ["Create item ", ["position"]] };
    expect(placeholderMismatches(["a"], source, { de: { a: "Eintrag erstellen" } })).toEqual([
      "de a",
    ]);
  });

  it("passes copy that is still English or was reworded away", () => {
    const source = { a: ["Create item ", ["position"]] };
    expect(placeholderMismatches(["a", "gone"], source, { de: { a: source.a } })).toEqual([]);
  });
});

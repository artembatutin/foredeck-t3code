import { describe, expect, it } from "vite-plus/test";

import { filterSettingsSections } from "./settings-search";

const SECTIONS = [
  { rows: [{ id: "usage", label: "Usage" }] },
  {
    title: "Connections",
    rows: [{ id: "SettingsEnvironments", label: "Environments" }],
  },
  {
    title: "Interface",
    rows: [
      { id: "SettingsAppearance", label: "Appearance" },
      { id: "SettingsFollowUp", label: "Chat" },
      { id: "SettingsKeyboard", label: "Keyboard" },
      { id: "SettingsVoice", label: "Voice" },
    ],
  },
  { title: "Code", rows: [{ id: "SettingsProjectOverview", label: "Projects" }] },
  {
    title: "Server settings",
    rows: [
      { id: "SettingsProviderAccounts", label: "Provider accounts" },
      { id: "SettingsEnvironmentSourceControl", label: "Source control" },
    ],
  },
];

function visible(query: string) {
  return filterSettingsSections(SECTIONS, query).map((section) => [
    section.title ?? null,
    section.rows.map((row) => row.label),
  ]);
}

describe("filterSettingsSections", () => {
  it.each([
    {
      query: "",
      expected: SECTIONS.map((section) => [
        section.title ?? null,
        section.rows.map((row) => row.label),
      ]),
    },
    { query: "appear", expected: [["Interface", ["Appearance"]]] },
    { query: "dark mode", expected: [["Interface", ["Appearance"]]] },
    { query: "microphone", expected: [["Interface", ["Voice"]]] },
    { query: "agent credits", expected: [["Server settings", ["Source control"]]] },
    { query: "vibration", expected: [["Interface", ["Chat"]]] },
    { query: "haptics", expected: [["Interface", ["Chat"]]] },
    { query: "opening threads", expected: [["Interface", ["Chat"]]] },
    { query: "read aloud", expected: [["Interface", ["Voice"]]] },
    {
      query: "server settings",
      expected: [["Server settings", ["Provider accounts", "Source control"]]],
    },
  ])("$query", ({ query, expected }) => {
    expect(visible(query)).toEqual(expected);
  });

  describe("About", () => {
    const ABOUT_SECTIONS = [{ rows: [{ id: "SettingsAbout", label: "About" }] }];
    const aboutVisible = (query: string) =>
      filterSettingsSections(ABOUT_SECTIONS, query).map((section) =>
        section.rows.map((row) => row.label),
      );

    it("is not found by diagnostics, which it does not hold", () => {
      expect(aboutVisible("diagnostics")).toEqual([]);
    });

    it.each([
      "licenses",
      "version",
      "client storage",
      "cache",
      "legal",
      "privacy",
      "terms",
      "open source licenses",
    ])("is found by %s", (query) => {
      expect(aboutVisible(query)).toEqual([["About"]]);
    });
  });
});

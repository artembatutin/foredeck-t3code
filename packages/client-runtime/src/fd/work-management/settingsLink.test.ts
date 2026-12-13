import { describe, expect, it } from "vite-plus/test";

import { workSettingsLinkLabel } from "./settingsLink.ts";

describe("workSettingsLinkLabel", () => {
  it.each([
    ["project", "Open project settings"],
    ["work-sources", "Open Work sources settings"],
    ["factory", "Open Factory settings"],
    ["factory-verify", "Open verify settings"],
  ] as const)("names the %s section it opens", (section, label) => {
    expect(workSettingsLinkLabel(section)).toBe(label);
  });
});

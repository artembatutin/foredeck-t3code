import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import { otherWaySendKeys } from "./otherWaySendKeys";

const SRC = NodePath.resolve(import.meta.dirname, "../..");

describe("otherWaySendKeys", () => {
  it("names Command keys on iOS", () => {
    expect(otherWaySendKeys("ios", "send")).toBe("Command-Return");
    expect(otherWaySendKeys("ios", "newline")).toBe("Command-Shift-Return");
  });

  it("names Ctrl keys on Android", () => {
    expect(otherWaySendKeys("android", "send")).toBe("Ctrl-Return");
    expect(otherWaySendKeys("android", "newline")).toBe("Ctrl-Shift-Return");
  });

  it("is what Settings → Chat names for the saved Return key choice", () => {
    const source = NodeFS.readFileSync(
      NodePath.join(SRC, "features/settings/SettingsFollowUpRouteScreen.tsx"),
      "utf8",
    );
    expect(source).toContain("otherWaySendKeys(");
    expect(source).toContain("composerEnterBehavior");
    expect(source).not.toContain("while sending");
  });
});

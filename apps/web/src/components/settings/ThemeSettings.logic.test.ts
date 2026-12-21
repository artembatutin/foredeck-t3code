import { describe, expect, it } from "vite-plus/test";

import { selectImportedTheme } from "./ThemeSettings.logic";

const never = () => {
  throw new Error("unexpected saver");
};

describe("selectImportedTheme", () => {
  it("does not select a one-mode theme whose half could not be saved", () => {
    expect(selectImportedTheme(["light"], { saveHalf: () => false, persistTheme: never })).toBe(
      null,
    );
    expect(selectImportedTheme(["dark"], { saveHalf: () => false, persistTheme: never })).toBe(
      null,
    );
  });

  it("names the saved half of a one-mode theme", () => {
    const saved: string[] = [];
    const saveHalf = (appearance: "light" | "dark") => {
      saved.push(appearance);
      return true;
    };
    expect(selectImportedTheme(["light"], { saveHalf, persistTheme: never })).toBe("light");
    expect(selectImportedTheme(["dark"], { saveHalf, persistTheme: never })).toBe("dark");
    expect(saved).toEqual(["light", "dark"]);
  });

  it("follows persistTheme for a theme with both modes", () => {
    expect(
      selectImportedTheme(["light", "dark"], { saveHalf: never, persistTheme: () => true }),
    ).toBe("active");
    expect(
      selectImportedTheme(["light", "dark"], { saveHalf: never, persistTheme: () => false }),
    ).toBe(null);
  });
});

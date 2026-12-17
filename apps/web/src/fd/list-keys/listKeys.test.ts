import { describe, expect, it } from "vite-plus/test";

import { fdListKeyStep } from "./index";

describe("fdListKeyStep", () => {
  it("moves down and up one row inside the list", () => {
    expect(fdListKeyStep("ArrowDown", 1, 4)).toBe(2);
    expect(fdListKeyStep("ArrowUp", 1, 4)).toBe(0);
  });

  it("does nothing past either end", () => {
    expect(fdListKeyStep("ArrowDown", 3, 4)).toBeNull();
    expect(fdListKeyStep("ArrowUp", 0, 4)).toBeNull();
  });

  it("jumps to the ends with Home and End", () => {
    expect(fdListKeyStep("Home", 2, 4)).toBe(0);
    expect(fdListKeyStep("End", 1, 4)).toBe(3);
    expect(fdListKeyStep("Home", 0, 4)).toBeNull();
    expect(fdListKeyStep("End", 3, 4)).toBeNull();
  });

  it("ignores other keys", () => {
    for (const key of ["Enter", " ", "Escape", "ArrowLeft", "ArrowRight", "Tab", "j"]) {
      expect(fdListKeyStep(key, 1, 4)).toBeNull();
    }
  });
});

import { describe, expect, it } from "vite-plus/test";

import { repositoryPathEditable } from "./membership.ts";

describe("repositoryPathEditable", () => {
  it("keeps the primary repository's path fixed, saved or not", () => {
    expect(repositoryPathEditable({ id: "primary" }, 0)).toBe(false);
    expect(repositoryPathEditable({}, 0)).toBe(false);
  });

  it("keeps a saved repository's path fixed", () => {
    expect(repositoryPathEditable({ id: "saved" }, 1)).toBe(false);
    expect(repositoryPathEditable({ id: "saved" }, 3)).toBe(false);
  });

  it("lets a row added and not yet saved take a path", () => {
    expect(repositoryPathEditable({}, 1)).toBe(true);
    expect(repositoryPathEditable({ id: undefined }, 2)).toBe(true);
  });
});

import { describe, expect, it } from "vite-plus/test";

import {
  lastFactorySearch,
  lastWorkSearch,
  rememberFactorySearch,
  rememberWorkSearch,
} from "./lastSearch";

describe("where going to a list page lands", () => {
  it("opens Work on its project, filters and open item, without what only a link asked for", () => {
    rememberWorkSearch({ project: "env:a", q: "login", item: "s:1", back: true, new: true });
    expect(lastWorkSearch()).toEqual({ project: "env:a", q: "login", item: "s:1" });
  });

  it("keeps a named project's filters, and opens another project's plain list", () => {
    rememberWorkSearch({ project: "env:a", q: "login" });
    expect(lastWorkSearch("env:a")).toEqual({ project: "env:a", q: "login" });
    expect(lastWorkSearch("env:b")).toEqual({ project: "env:b" });
  });

  it("opens the page of projects when Work was left on it", () => {
    rememberWorkSearch({ project: "env:a" });
    rememberWorkSearch({});
    expect(lastWorkSearch()).toEqual({});
  });

  it("opens Factory on its project and open item", () => {
    const search = { project: "env:a", item: "s:1", itemProject: "env:a" };
    rememberFactorySearch(search);
    expect(lastFactorySearch()).toEqual(search);
  });
});

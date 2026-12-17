import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import type { PullRequestListPreferences } from "../../components/pullRequest/pullRequestListPreferences";
import { PullRequestFilterChips, pullRequestSearchOnly } from "./index";

const chips = (search: PullRequestListPreferences, onChange = vi.fn(), clears = true) => (
  <PullRequestFilterChips
    search={search}
    hosts={[{ value: "git.example.test", label: "Example" }]}
    servers={[{ value: "env-a", label: "Laptop" }]}
    clears={clears}
    onChange={onChange}
  />
);
const shown = () =>
  page
    .getByRole("listitem")
    .elements()
    .map((node) => node.textContent);

describe("PullRequestFilterChips", () => {
  it("shows nothing for the whole list", async () => {
    await using _screen = await render(chips({ state: "open", involvement: "all" }));
    expect(document.querySelector("[data-fd-filters]")).toBeNull();
  });

  it("names each filter and takes one off", async () => {
    const onChange = vi.fn();
    await using _screen = await render(
      chips(
        {
          state: "merged",
          involvement: "authored",
          labels: ["bug", "docs"],
          draft: "hide",
          checks: "failing",
          host: "git.example.test",
          environmentId: "env-a" as never,
        },
        onChange,
      ),
    );
    expect(shown()).toEqual([
      "State: Merged",
      "Involvement: Authored",
      "Label: bug",
      "Label: docs",
      "Hide drafts",
      "Checks: Failing",
      "Host: Example",
      "Server: Laptop",
    ]);
    await userEvent.click(page.getByRole("button", { name: "Remove filter Label: bug" }));
    expect(onChange).toHaveBeenLastCalledWith({ labels: ["docs"] });
  });

  it("clears every filter and the search, and keeps the project", async () => {
    const onChange = vi.fn();
    const search: PullRequestListPreferences = {
      state: "closed",
      involvement: "all",
      q: "berth",
      projectId: "project-a" as never,
      environmentId: "env-a" as never,
    };
    await using _screen = await render(chips(search, onChange));
    // The project's server is part of the project, so it is no filter of its own.
    expect(shown()).toEqual(["State: Closed"]);
    await userEvent.click(page.getByRole("button", { name: "Clear filters" }));
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ q: undefined, state: "open", environmentId: "env-a" }),
    );
    expect(onChange.mock.lastCall?.[0]).not.toHaveProperty("projectId");
  });

  it("leaves Clear filters to an empty result", async () => {
    await using _screen = await render(
      chips({ state: "closed", involvement: "all" }, vi.fn(), false),
    );
    expect(shown()).toEqual(["State: Closed"]);
    expect(page.getByRole("button", { name: "Clear filters" }).elements()).toEqual([]);
  });

  it("tells a search alone from a search under filters", () => {
    expect(pullRequestSearchOnly({ state: "open", involvement: "all", q: "berth" })).toBe(true);
    expect(pullRequestSearchOnly({ state: "closed", involvement: "all", q: "berth" })).toBe(false);
  });
});

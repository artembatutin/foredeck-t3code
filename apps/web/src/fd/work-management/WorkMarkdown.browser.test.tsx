import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import "../../index.css";
import { WorkMarkdown } from "./WorkMarkdown";

const environmentId = EnvironmentId.make("environment-local");

describe("WorkMarkdown", () => {
  it("renders headings and code instead of the typed Markdown", async () => {
    await using screen = await render(
      <WorkMarkdown environmentId={environmentId} text={"## Goal\nRun `vp test` first."} />,
    );

    await expect.element(screen.getByRole("heading", { name: "Goal" })).toBeVisible();
    await expect.element(screen.getByText("vp test", { exact: true })).toBeVisible();
    expect(screen.container.textContent).not.toContain("##");
  });

  it("folds a tall text behind Show more and unfolds it", async () => {
    const text = Array.from({ length: 40 }, (_, index) => `Line ${index + 1}`).join("\n");
    await using _screen = await render(
      <WorkMarkdown environmentId={environmentId} text={text} fold />,
    );

    const showMore = page.getByRole("button", { name: "Show more" });
    await expect.element(showMore).toHaveAttribute("aria-expanded", "false");
    await showMore.click();
    await expect
      .element(page.getByRole("button", { name: "Show less" }))
      .toHaveAttribute("aria-expanded", "true");
  });

  it("offers no fold for a short text", async () => {
    await using screen = await render(
      <WorkMarkdown environmentId={environmentId} text={"First line\nSecond line"} fold />,
    );

    // The typed line break splits the text at a <br>; toHaveTextContent compares the whole text.
    await expect.element(screen.getByRole("paragraph")).toHaveTextContent("First line Second line");
    expect(screen.container.querySelector("button")).toBeNull();
  });
});

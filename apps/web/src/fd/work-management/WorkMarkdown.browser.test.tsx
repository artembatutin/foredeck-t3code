import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import "../../index.css";
import { WORK_MARKDOWN_HEADINGS_CLASS, WorkMarkdown } from "./WorkMarkdown";
import { WorkPanelSection } from "./WorkPanelSection";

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

  it("renders a description's heading a step below the panel section's title", async () => {
    await using screen = await render(
      <WorkPanelSection title="Description" label="Description">
        <WorkMarkdown environmentId={environmentId} text={"## Evidence\nRead on main."} />
      </WorkPanelSection>,
    );

    const heading = screen.getByRole("heading", { name: "Evidence" });
    await expect.element(heading).toBeVisible();
    const element = heading.element() as HTMLElement;
    expect(element.closest(`[class="${WORK_MARKDOWN_HEADINGS_CLASS}"]`)).not.toBeNull();
    const sectionTitle = screen.getByRole("heading", { name: "Description" }).element();
    const size = (node: Element) => Number.parseFloat(getComputedStyle(node).fontSize);
    expect(size(element)).toBeLessThan(size(sectionTitle));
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

  it("shows a mentioned person's name tinted", async () => {
    const bo = { id: "acc-bo", label: "Bo Chen" };
    await using mentioned = await render(
      <WorkMarkdown environmentId={environmentId} text="Over to @Bo Chen." mentions={[bo]} />,
    );
    const mention = mentioned.container.querySelector("[data-work-mention]");
    expect(mention?.textContent).toBe("@Bo Chen");
    expect(mention?.className).toContain("text-primary");
    expect(mentioned.container.textContent).toBe("Over to @Bo Chen.");
  });

  it("shows the same text without a mention as typed", async () => {
    await using plain = await render(
      <WorkMarkdown environmentId={environmentId} text="Over to @Bo Chen." />,
    );
    await expect.element(plain.getByRole("paragraph")).toHaveTextContent("Over to @Bo Chen.");
    expect(plain.container.querySelector("[data-work-mention]")).toBeNull();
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

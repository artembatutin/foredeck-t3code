import appCss from "~/index.css?inline";
import { describe, expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { observeResize } from "../../lib/observeResize";
import { SettingsPageContainer, SettingsSection } from "../../components/settings/settingsLayout";

// Stands in for project Settings: Work sources answers after Settings opened at Factory.
function ProjectSettings({ workSourcesHeight }: { readonly workSourcesHeight: number }) {
  return (
    <SettingsPageContainer>
      <SettingsSection title="Repositories">
        <div style={{ height: 600 }} />
      </SettingsSection>
      <SettingsSection title="Work sources">
        <div style={{ height: workSourcesHeight }} />
      </SettingsSection>
      <SettingsSection id="factory" title="Factory">
        <div style={{ height: 3000 }} />
      </SettingsSection>
    </SettingsPageContainer>
  );
}

// Where the page's first content sits: its 1.5rem top padding, clear of the pane's top fade.
const PAGE_TOP = 24;

const appStyles = () => {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  return { [Symbol.dispose]: () => style.remove() };
};

async function openAtFactory() {
  const container = document.createElement("div");
  container.style.cssText = "display: flex; flex-direction: column; height: 600px;";
  const screen = await render(<ProjectSettings workSourcesHeight={40} />, {
    container,
    router: "/settings/projects#factory",
  });
  const pane = container.querySelector<HTMLElement>("[data-settings-page-scroll]")!;
  const heading = screen.getByRole("heading", { name: "Factory" }).element();
  const headingTop = () => heading.getBoundingClientRect().top - pane.getBoundingClientRect().top;
  return { screen, pane, headingTop };
}

describe("opening project Settings at the Factory section", () => {
  it("ends with the Factory heading at the top when a block above it renders late", async () => {
    using _styles = appStyles();
    const { screen, headingTop } = await openAtFactory();
    await using _screen = screen;

    // Work sources answers while Settings is still scrolling to Factory.
    await screen.rerender(<ProjectSettings workSourcesHeight={1500} />);

    await expect.poll(headingTop).toBeCloseTo(PAGE_TOP, 0);
  });

  it("leaves the page where the user scrolled it when a block above renders late", async () => {
    using _styles = appStyles();
    const { screen, pane, headingTop } = await openAtFactory();
    await using _screen = screen;
    await expect.poll(headingTop).toBeCloseTo(PAGE_TOP, 0);

    pane.dispatchEvent(new WheelEvent("wheel", { deltaY: -300, bubbles: true }));
    pane.scrollBy({ top: -300, behavior: "instant" });
    const readingAt = pane.scrollTop;
    await screen.rerender(<ProjectSettings workSourcesHeight={1500} />);
    // The page's resize reaches every subscriber at once, the follow's included.
    await new Promise<void>((resolve) => {
      const unobserve = observeResize(pane.firstElementChild!, () => {
        unobserve();
        resolve();
      });
    });

    expect(pane.scrollTop).toBe(readingAt);
    expect(headingTop()).toBeGreaterThan(1000);
  });
});

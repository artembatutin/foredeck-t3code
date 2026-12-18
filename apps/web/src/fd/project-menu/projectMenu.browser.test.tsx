import { describe, expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { FdNeedsYouCount, FdProjectMenu } from ".";

const projects = [
  { key: "a", title: "Alpha", needsYou: <FdNeedsYouCount count={3} /> },
  { key: "b", title: "Beta", needsYou: <FdNeedsYouCount count={0} /> },
];
const items = () => [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];

describe("FdProjectMenu", () => {
  it("names the project shown and what needs you in each, and chooses one or all", async () => {
    const onChoose = vi.fn();
    await using screen = await render(
      <FdProjectMenu projects={projects} chosen="b" onChoose={onChoose} />,
    );
    const button = screen.container.querySelector("button")!;
    expect(button.textContent).toBe("Beta");
    await act(() => button.click());
    expect(items().map((item) => item.textContent)).toEqual([
      "All projects",
      "Alpha3 need you",
      "Beta",
    ]);
    expect(items().map((item) => item.getAttribute("aria-checked"))).toEqual([
      "false",
      "false",
      "true",
    ]);
    await act(() => items()[0]!.click());
    expect(onChoose).toHaveBeenLastCalledWith(null);
  });

  it("draws nothing for a single project", async () => {
    await using screen = await render(
      <FdProjectMenu projects={projects.slice(0, 1)} chosen={null} onChoose={() => {}} />,
    );
    expect(screen.container.querySelector("button")).toBeNull();
  });
});

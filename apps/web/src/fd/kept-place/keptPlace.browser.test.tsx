import { useRef } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { observeResize } from "../../lib/observeResize";
import { useKeptScroll, useKeptState } from "./index";

function List({ keptAs, rows }: { keptAs: string | undefined; rows: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useKeptScroll(ref, keptAs);
  const [open, setOpen] = useKeptState(keptAs, false);
  return (
    <>
      <button type="button" onClick={() => setOpen(!open)}>
        {open ? "Unfolded" : "Folded"}
      </button>
      <div ref={ref} data-scroller="" style={{ height: 100, overflowY: "auto" }}>
        <div style={{ height: rows * 20 }} />
      </div>
    </>
  );
}

const scroller = () => document.querySelector<HTMLElement>("[data-scroller]")!;
const scrollTo = async (top: number) => {
  const scrolled = new Promise((resolve) =>
    scroller().addEventListener("scroll", resolve, { once: true }),
  );
  scroller().scrollTop = top;
  await scrolled;
};

describe("a list's kept place", () => {
  it("comes back scrolled and unfolded as it was left", async () => {
    {
      await using screen = await render(<List keptAs="back" rows={100} />);
      await screen.getByRole("button").click();
      await scrollTo(640);
    }
    await using screen = await render(<List keptAs="back" rows={100} />);
    expect(scroller().scrollTop).toBe(640);
    await expect.element(screen.getByRole("button")).toHaveTextContent("Unfolded");
  });

  it("waits for rows that arrive after the page, and keeps the place if left before they do", async () => {
    {
      await using _screen = await render(<List keptAs="late" rows={100} />);
      await scrollTo(640);
    }
    {
      await using _screen = await render(<List keptAs="late" rows={10} />);
      expect(scroller().scrollTop).toBe(100);
    }
    await using screen = await render(<List keptAs="late" rows={10} />);
    await screen.rerender(<List keptAs="late" rows={100} />);
    await vi.waitFor(() => expect(scroller().scrollTop).toBe(640));
  });

  it("leaves the list alone once the user scrolls it", async () => {
    {
      await using _screen = await render(<List keptAs="taken" rows={100} />);
      await scrollTo(640);
    }
    await using screen = await render(<List keptAs="taken" rows={10} />);
    scroller().dispatchEvent(new WheelEvent("wheel"));
    await scrollTo(40);
    await screen.rerender(<List keptAs="taken" rows={100} />);
    // Delivered after the list's own observer has seen the rows arrive.
    await new Promise<void>((resolve) =>
      observeResize(scroller().firstElementChild!, () => resolve()),
    );
    expect(scroller().scrollTop).toBe(40);
  });

  it("keeps each list's place apart, and starts an unseen one at the top", async () => {
    await using screen = await render(<List keptAs="one" rows={100} />);
    await scrollTo(300);
    await screen.rerender(<List keptAs="two" rows={100} />);
    expect(scroller().scrollTop).toBe(0);
    await screen.rerender(<List keptAs="one" rows={100} />);
    expect(scroller().scrollTop).toBe(300);
  });
});

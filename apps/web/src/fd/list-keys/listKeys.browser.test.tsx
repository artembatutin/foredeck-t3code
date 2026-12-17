import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { registerCommands } from "../../shortcuts/dispatcher";
import { useFdEscapeClosesPanel } from "./index";

function Page({ close }: { close: (() => void) | null }) {
  useFdEscapeClosesPanel(close);
  return (
    <>
      <input type="search" aria-label="Search" />
      <textarea aria-label="Comment" />
    </>
  );
}

/** The page's own Escape, which leaves the page when nothing else took the key. */
const onLeavePage = () => {
  const leave = vi.fn();
  registerCommands(
    {},
    { observe: (event, consumed) => void (event.key === "Escape" && !consumed && leave()) },
  );
  return leave;
};

describe("useFdEscapeClosesPanel", () => {
  it("closes the panel instead of leaving the page, and leaves the page once it is closed", async () => {
    const leave = onLeavePage();
    const close = vi.fn();
    await using screen = await render(<Page close={close} />);
    await screen.getByLabelText("Search").click();
    await userEvent.keyboard("{Escape}");
    expect(close).toHaveBeenCalledTimes(1);
    expect(leave).not.toHaveBeenCalled();

    await screen.rerender(<Page close={null} />);
    await userEvent.keyboard("{Escape}");
    expect(close).toHaveBeenCalledTimes(1);
    expect(leave).toHaveBeenCalledTimes(1);
  });

  it("only leaves a field of the panel, so a half-written comment stays", async () => {
    const close = vi.fn();
    await using screen = await render(<Page close={close} />);
    const comment = screen.getByLabelText("Comment");
    await comment.fill("half written");
    await userEvent.keyboard("{Escape}");
    expect(close).not.toHaveBeenCalled();
    await expect.element(comment).not.toHaveFocus();
    await expect.element(comment).toHaveValue("half written");
  });
});

import { useRef } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { registerCommands } from "../../shortcuts/dispatcher";
import { useFdEscapeClosesPanel, useFdListKeys } from "./index";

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

describe("useFdListKeys", () => {
  function List({ open, onOpen }: { open: string | null; onOpen: (key: string) => void }) {
    const page = useRef<HTMLDivElement>(null);
    const search = useRef<HTMLInputElement>(null);
    useFdListKeys(page, { find: () => search.current?.focus() });
    return (
      <>
        <div ref={page}>
          <input ref={search} type="search" aria-label="Search" />
          {["a", "b", "c", "d"].map((key) => (
            <div key={key} hidden={key === "c"}>
              <button
                type="button"
                data-fd-row-open=""
                aria-current={open === key ? "true" : undefined}
                onClick={() => onOpen(key)}
              >
                Row {key}
              </button>
              <button type="button">Menu {key}</button>
            </div>
          ))}
        </div>
        <div role="dialog">
          <input aria-label="Name" />
        </div>
      </>
    );
  }

  it("walks the rows from the search, past a folded one, and opens only on Enter", async () => {
    const onOpen = vi.fn();
    await using screen = await render(<List open={null} onOpen={onOpen} />);
    await screen.getByLabelText("Search").click();
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(screen.getByText("Row a")).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    await expect.element(screen.getByText("Row d")).toHaveFocus();
    await userEvent.keyboard("{Home}{ArrowUp}");
    await expect.element(screen.getByText("Row a")).toHaveFocus();
    expect(onOpen).not.toHaveBeenCalled();
    await userEvent.keyboard("{Enter}");
    expect(onOpen.mock.calls).toEqual([["a"]]);
  });

  it("opens the row it moves to while an item is open beside the list", async () => {
    const onOpen = vi.fn();
    await using screen = await render(<List open="a" onOpen={onOpen} />);
    screen.getByText("Row a").element().focus();
    await userEvent.keyboard("{ArrowDown}");
    expect(onOpen.mock.calls).toEqual([["b"]]);
  });

  it("goes to the search on Cmd or Ctrl+F, but not from a dialog", async () => {
    await using screen = await render(<List open={null} onOpen={() => undefined} />);
    screen.getByText("Menu b").element().focus();
    await userEvent.keyboard("{Control>}f{/Control}");
    await expect.element(screen.getByLabelText("Search")).toHaveFocus();
    await screen.getByLabelText("Name").click();
    await userEvent.keyboard("{Control>}f{/Control}");
    await expect.element(screen.getByLabelText("Name")).toHaveFocus();
  });
});

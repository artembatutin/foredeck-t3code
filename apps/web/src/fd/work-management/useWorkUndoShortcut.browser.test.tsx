import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ToastProvider } from "../../components/ui/toast";
import { useWorkToasts } from "./useWorkToasts";
import { useWorkUndoShortcut } from "./useWorkUndoShortcut";

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const { DEFAULT_RESOLVED_KEYBINDINGS } = await import("@t3tools/shared/keybindings");
  return { ...actual, primaryServerKeybindingsAtom: Atom.make(DEFAULT_RESOLVED_KEYBINDINGS) };
});

/** The Work page: a change whose toast offers Undo, and a text field. */
function Work({ run }: { readonly run: () => Promise<boolean> }) {
  useWorkUndoShortcut();
  const toasts = useWorkToasts();
  return (
    <>
      <button
        type="button"
        onClick={() =>
          toasts.add({
            type: "success",
            title: "fd-1 moved to Done",
            undo: { label: "Undo", undone: "Undone. fd-1 is back in Todo", run },
          })
        }
      >
        Move
      </button>
      <input aria-label="Title" defaultValue="Title" />
    </>
  );
}

const renderWork = async (run: () => Promise<boolean>) => {
  const screen = await render(
    <ToastProvider>
      <Work run={run} />
    </ToastProvider>,
  );
  await userEvent.click(page.getByRole("button", { name: "Move" }));
  await expect.element(page.getByText("fd-1 moved to Done")).toBeVisible();
  return screen;
};

const pressUndo = () => userEvent.keyboard("{Control>}z{/Control}");

describe("the Work undo shortcut", () => {
  it("runs the latest change's Undo once and says what it put back", async () => {
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    const run = vi.fn(async () => true);
    await using _screen = await renderWork(run);

    await pressUndo();
    await expect.element(page.getByText("Undone. fd-1 is back in Todo")).toBeVisible();
    expect(run).toHaveBeenCalledOnce();

    await pressUndo();
    expect(run).toHaveBeenCalledOnce();
  });

  it("runs it after its toast has gone", async () => {
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    const run = vi.fn(async () => true);
    await using _screen = await renderWork(run);
    await userEvent.click(page.getByRole("button", { name: "Dismiss notification" }));
    await expect.element(page.getByText("fd-1 moved to Done")).not.toBeInTheDocument();

    await pressUndo();
    await expect.element(page.getByText("Undone. fd-1 is back in Todo")).toBeVisible();
    expect(run).toHaveBeenCalledOnce();
  });

  it("leaves the key to a focused text field", async () => {
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    const run = vi.fn(async () => true);
    await using _screen = await renderWork(run);
    await userEvent.click(page.getByRole("textbox", { name: "Title" }));

    await pressUndo();
    expect(run).not.toHaveBeenCalled();
  });

  it("does nothing thirty seconds after the change", async () => {
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    const run = vi.fn(async () => true);
    await using _screen = await renderWork(run);
    using _now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 30_000);

    await pressUndo();
    expect(run).not.toHaveBeenCalled();
  });
});

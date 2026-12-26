import { createRef } from "react";
import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { requestConfirmDialog, resetConfirmDialogForTests } from "~/confirmDialog";
import { act, render } from "../../../test/render";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { Dialog, DialogClose, DialogPopup, DialogTitle } from "./dialog";

describe("dialog initial focus", () => {
  it.each([
    {
      label: "destructive opt-in",
      options: { variant: "destructive", initialFocus: "confirm" },
      focused: "Cancel",
      confirmed: false,
    },
    { label: "opt-in", options: { initialFocus: "confirm" }, focused: "Confirm", confirmed: true },
  ] as const)(
    "focuses $focused for a $label confirmation",
    async ({ options, focused, confirmed }) => {
      resetConfirmDialogForTests();
      await using _screen = await render(<ConfirmDialogHost />);
      let confirmation: Promise<boolean> | undefined;
      await act(() => {
        confirmation = requestConfirmDialog("Continue?", options);
      });

      await expect.element(page.getByRole("button", { name: focused, exact: true })).toHaveFocus();
      await userEvent.keyboard("{Enter}");
      await expect(confirmation).resolves.toBe(confirmed);
    },
  );

  it("lets the page take a click straight after Escape closes the dialog", async () => {
    const behindRef = createRef<HTMLButtonElement>();
    await using _screen = await render(
      <>
        <button ref={behindRef} type="button">
          Behind the dialog
        </button>
        <Dialog defaultOpen>
          <DialogPopup>
            <DialogTitle>New item</DialogTitle>
            <DialogClose>Cancel</DialogClose>
          </DialogPopup>
        </Dialog>
      </>,
    );
    await expect.element(page.getByRole("dialog")).toBeVisible();
    // The open modal hides the page from the accessibility tree, so a role query cannot reach it.
    const behind = behindRef.current!;

    await userEvent.keyboard("{Escape}");

    const { left, top, width, height } = behind.getBoundingClientRect();
    expect(document.elementFromPoint(left + width / 2, top + height / 2)).toBe(behind);
  });
});

import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { FdFold } from "./index";

it("toggles with Enter and Space, and draws no native details", async () => {
  await using screen = await render(<FdFold summary="Details">The folded record</FdFold>);
  const fold = page.getByRole("button", { name: "Details" });
  await expect.element(fold).toHaveAttribute("aria-expanded", "false");
  await expect.element(page.getByText("The folded record")).not.toBeVisible();
  expect(screen.container.querySelector("details, summary")).toBeNull();

  (fold.element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(fold).toHaveAttribute("aria-expanded", "true");
  await expect.element(page.getByText("The folded record")).toBeVisible();

  await userEvent.keyboard(" ");
  await expect.element(fold).toHaveAttribute("aria-expanded", "false");
  await expect.element(page.getByText("The folded record")).not.toBeVisible();
});

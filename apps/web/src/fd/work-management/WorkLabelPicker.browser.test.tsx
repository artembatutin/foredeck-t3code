import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { WorkLabelPicker } from "./WorkLabelPicker";

const carried = new Map([
  ["ui", 3],
  ["android", 2],
  ["store", 1],
]);

function Harness({
  canCreate,
  initial = [],
  onAdd,
}: {
  canCreate: boolean;
  initial?: ReadonlyArray<string>;
  onAdd?: (labels: ReadonlyArray<string>) => void;
}) {
  const [applied, setApplied] = useState(initial);
  return (
    <div>
      <output aria-label="Applied">{applied.join(",")}</output>
      <WorkLabelPicker
        carried={carried}
        applied={applied}
        canCreate={canCreate}
        onAdd={(labels) => {
          onAdd?.(labels);
          setApplied([...applied, ...labels]);
        }}
        onRemove={(label) => setApplied(applied.filter((other) => other !== label))}
      />
    </div>
  );
}

const findField = () => page.getByRole("combobox", { name: "Find a label" });
const rows = () =>
  [...document.querySelectorAll<HTMLElement>('[role="option"]')].map((row) => row.textContent);
const open = async () => {
  await userEvent.click(page.getByRole("combobox", { name: "Add label" }));
  await expect.element(findField()).toHaveFocus();
};

it("suggests the carried labels with their counts, applied ones first", async () => {
  await using _screen = await render(<Harness canCreate initial={["store"]} />);
  await open();
  expect(rows()).toEqual(["store 1", "android 2", "ui 3"]);
  await expect
    .element(page.getByRole("option", { name: "store 1" }))
    .toHaveAttribute("data-chosen", "true");
});

it("offers to create the typed label only where creating is allowed", async () => {
  {
    await using _screen = await render(<Harness canCreate />);
    await open();
    await userEvent.fill(findField(), "andr");
    await expect.element(page.getByRole("option", { name: "Create “andr”" })).toBeVisible();
  }
  {
    await using _screen = await render(<Harness canCreate={false} />);
    await open();
    await userEvent.fill(findField(), "andr");
    await expect.element(page.getByRole("option", { name: "android 2" })).toBeVisible();
    expect(page.getByRole("option", { name: /Create/ }).elements()).toHaveLength(0);
  }
});

it("picks the highlighted row on Enter, moved with the arrow keys", async () => {
  const onAdd = vi.fn();
  await using _screen = await render(<Harness canCreate onAdd={onAdd} />);
  await open();
  // The first row starts highlighted: android, then store, then ui.
  await userEvent.keyboard("{ArrowDown}{Enter}");
  expect(onAdd).toHaveBeenLastCalledWith(["store"]);
  await expect.element(page.getByLabelText("Applied")).toHaveTextContent("store");
  // The picker stays open, its text cleared, for the next label, with store now listed first;
  // the highlight stays on the second row, so the next one down is ui.
  await expect.element(findField()).toHaveValue("");
  await expect.poll(rows).toEqual(["store 1", "android 2", "ui 3"]);
  await userEvent.keyboard("{ArrowDown}{Enter}");
  expect(onAdd).toHaveBeenLastCalledWith(["ui"]);
});

it("adds two labels from a pasted “a, b”", async () => {
  const onAdd = vi.fn();
  await using _screen = await render(<Harness canCreate onAdd={onAdd} />);
  await open();
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", "a, b");
  findField()
    .element()
    .dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  expect(onAdd).toHaveBeenCalledWith(["a", "b"]);
  await expect.element(page.getByLabelText("Applied")).toHaveTextContent("a,b");
});

it("adds each label of a typed “a, b” on Enter once its create row is highlighted", async () => {
  const onAdd = vi.fn();
  await using _screen = await render(<Harness canCreate onAdd={onAdd} />);
  await open();
  await userEvent.fill(findField(), "a, b");
  await expect.element(page.getByRole("option", { name: "Add “a, b”" })).toBeVisible();
  // Typed text never applies by itself.
  await userEvent.keyboard("{Enter}");
  expect(onAdd).not.toHaveBeenCalled();
  await userEvent.keyboard("{ArrowDown}{Enter}");
  expect(onAdd).toHaveBeenLastCalledWith(["a", "b"]);
});

it("closes on Escape back to its button, without letting the key reach the page", async () => {
  const reachedPage: Array<KeyboardEvent> = [];
  const onPageKey = (event: KeyboardEvent) => {
    if (event.key === "Escape" && !event.defaultPrevented) reachedPage.push(event);
  };
  window.addEventListener("keydown", onPageKey);
  using _listener = { [Symbol.dispose]: () => window.removeEventListener("keydown", onPageKey) };
  await using _screen = await render(<Harness canCreate />);
  await open();
  await userEvent.keyboard("{Escape}");
  await expect.element(findField()).not.toBeInTheDocument();
  await expect.element(page.getByRole("combobox", { name: "Add label" })).toHaveFocus();
  expect(reachedPage).toHaveLength(0);
});

import appCss from "~/index.css?inline";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { ReviewRow } from "./ReviewRow";

const location =
  "apps/server/src/fd/factory/mcp/delivery/review/rounds/handlers/reviewFindingRows.ts:879";

const withAppCss = () => {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  return { [Symbol.dispose]: () => style.remove() };
};

const row = (expanded: boolean) => (
  <div style={{ width: 480 }}>
    <ul>
      <ReviewRow
        location={location}
        text={"The reviewer's words about this line.\nA second line."}
        expanded={expanded}
        onPress={() => {}}
      />
    </ul>
  </div>
);

it("shows an open row's location whole and leaves the reviewer's words room", async () => {
  using _css = withAppCss();
  await using screen = await render(row(true));
  const holder = screen.getByText(location).element() as HTMLElement;
  const words = screen.getByRole("button").element() as HTMLElement;

  expect(location.length).toBeGreaterThan(85);
  expect(holder.textContent).toBe(location);
  expect(holder.clientWidth).toBeGreaterThan(0);
  expect(holder.scrollWidth).toBeLessThanOrEqual(holder.clientWidth);
  expect(words.getBoundingClientRect().width).toBeGreaterThan(0);
});

it("cuts a closed row's location to one line", async () => {
  using _css = withAppCss();
  await using screen = await render(row(false));
  const holder = screen.getByText(location).element() as HTMLElement;

  expect(holder.scrollWidth).toBeGreaterThan(holder.clientWidth);
});

/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

vi.mock("gt-react-native", () => ({ useGT: () => (text: TemplateStringsArray) => text.join("") }));
vi.mock("react-native", () => ({
  Pressable: (props: { readonly children?: ReactNode }) => <button>{props.children}</button>,
  View: (props: { readonly children?: ReactNode }) => <div>{props.children}</div>,
}));
vi.mock("../../components/ui/ListSection", () => ({ ListSection: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: (props: {
    readonly children?: ReactNode;
    readonly selectable?: boolean;
    readonly numberOfLines?: number;
  }) => (
    <span
      data-selectable={String(props.selectable === true)}
      data-lines={props.numberOfLines === undefined ? "none" : String(props.numberOfLines)}
    >
      {props.children}
    </span>
  ),
}));

import { ReviewRow } from "./ReviewRow";

const location = "apps/mobile/src/fd/review-findings/a/very/long/path/ReviewRow.tsx:62";

afterEach(() => vi.unstubAllGlobals());

function renderLocation(expanded: boolean) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() =>
    root.render(
      <ReviewRow location={location} text="The finding." expanded={expanded} onPress={() => {}} />,
    ),
  );
  const span = [...container.querySelectorAll("span")].find((el) => el.textContent === location);
  const result = {
    selectable: span?.dataset.selectable,
    lines: span?.dataset.lines,
  };
  act(() => root.unmount());
  return result;
}

it("shows an open finding's location in full and selectable", () => {
  expect(renderLocation(true)).toEqual({ selectable: "true", lines: "none" });
});

it("keeps a closed finding's location to one line, not selectable", () => {
  expect(renderLocation(false)).toEqual({ selectable: "false", lines: "1" });
});

/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

vi.mock("react-native", () => ({
  Pressable: (props: {
    readonly children?: ReactNode;
    readonly accessibilityRole?: string;
    readonly accessibilityState?: { readonly expanded?: boolean };
    readonly disabled?: boolean;
    readonly onPress?: () => void;
  }) => (
    <div
      data-role={props.accessibilityRole}
      data-expanded={String(props.accessibilityState?.expanded)}
      onClick={props.disabled ? undefined : props.onPress}
    >
      {props.children}
    </div>
  ),
  View: (props: { readonly children?: ReactNode }) => <div>{props.children}</div>,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: (props: { readonly children?: ReactNode }) => <span>{props.children}</span>,
}));
vi.mock("../../components/ui/AppSymbol", () => ({
  SymbolView: (props: { readonly name: string }) => <i data-symbol={props.name} />,
}));

import { ArrangementSectionHeading } from "./ArrangementSectionHeading";

afterEach(() => vi.unstubAllGlobals());

function renderHeading(element: ReactNode) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(element));
  const pressable = container.querySelector("[data-role]");
  const heading = {
    role: pressable?.getAttribute("data-role") ?? null,
    expanded: pressable?.getAttribute("data-expanded") ?? null,
    symbol: container.querySelector("[data-symbol]")?.getAttribute("data-symbol") ?? null,
    text: container.textContent,
    press: () =>
      act(() => {
        for (const el of container.querySelectorAll("div")) (el as HTMLElement).click();
      }),
  };
  return { heading, unmount: () => act(() => root.unmount()) };
}

it("announces a closed Settled heading as a collapsed button with a chevron that toggles", () => {
  const onToggle = vi.fn();
  const { heading, unmount } = renderHeading(
    <ArrangementSectionHeading label="Settled (12)" disclosure={{ expanded: false, onToggle }} />,
  );
  expect(heading).toMatchObject({
    role: "button",
    expanded: "false",
    symbol: "chevron.down",
    text: "Settled (12)",
  });
  heading.press();
  expect(onToggle).toHaveBeenCalledTimes(1);
  unmount();
});

it("announces an open Settled heading as expanded", () => {
  const { heading, unmount } = renderHeading(
    <ArrangementSectionHeading
      label="Settled (12)"
      disclosure={{ expanded: true, onToggle: () => {} }}
    />,
  );
  expect(heading).toMatchObject({ role: "button", expanded: "true", symbol: "chevron.down" });
  unmount();
});

it("leaves a Pinned heading as plain text with no chevron that presses nothing", () => {
  const onToggle = vi.fn();
  const { heading, unmount } = renderHeading(<ArrangementSectionHeading label="Pinned (2)" />);
  expect(heading).toMatchObject({ role: null, symbol: null, text: "Pinned (2)" });
  heading.press();
  expect(onToggle).not.toHaveBeenCalled();
  unmount();
});

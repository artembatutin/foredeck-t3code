import appCss from "~/index.css?inline";
import { useRef } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { act, fakeTimers, render } from "../../../test/render";
import { AnchoredToastProvider, ToastProvider } from "../../components/ui/toast";
import { useWorkToasts } from "./useWorkToasts";

type WorkToast = Parameters<ReturnType<typeof useWorkToasts>["add"]>[0];

const appStyles = () => {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  return { [Symbol.dispose]: () => style.remove() };
};

/** A Work surface with or without an item panel, whose foot the toasts sit above. */
function Work({ panel, toast }: { readonly panel: boolean; readonly toast: WorkToast }) {
  const anchor = useRef<HTMLDivElement>(null);
  const toasts = useWorkToasts(panel ? anchor : undefined);
  return (
    <div className="flex h-[600px] w-full flex-col">
      <button type="button" onClick={() => toasts.add({ ...toast, timeout: 0 })}>
        Raise
      </button>
      {panel ? <div ref={anchor} className="mt-auto h-0" /> : null}
    </div>
  );
}

/** Raises `toast` in a narrow window and returns it once it has settled in place. */
const raiseNarrow = async (panel: boolean, toast: WorkToast) => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(320, 640);
  const screen = await render(
    <ToastProvider>
      <AnchoredToastProvider>
        <Work panel={panel} toast={toast} />
      </AnchoredToastProvider>
    </ToastProvider>,
  );
  await page.getByRole("button", { name: "Raise" }).click();
  const raised = page.getByRole("dialog", { name: title });
  await expect.element(raised).toBeVisible();
  // The corner toast slides in from past the window's edge; measure where it settles.
  await expect.poll(() => document.querySelector("[data-starting-style]")).toBeNull();
  await Promise.all(document.getAnimations().map((animation) => animation.finished));
  return {
    raised,
    async [Symbol.asyncDispose]() {
      await screen[Symbol.asyncDispose]();
      await page.viewport(viewport.width, viewport.height);
    },
  };
};

const title = "Could not move TSC-11512";
const rectOf = (element: Element | null) => {
  if (element === null) throw new Error("missing element");
  return element.getBoundingClientRect();
};

describe.each([
  { where: "in the corner", panel: false },
  { where: "above the item panel", panel: true },
])("a Work toast $where", ({ panel }) => {
  it("keeps all five buttons of a refusal inside the toast and the window", async () => {
    using _styles = appStyles();
    const reachable = ["On Hold", "Ready for QA", "Blocked", "Clarifications needed"];
    await using toast = await raiseNarrow(panel, {
      type: "error",
      title,
      description: "No Jira transition reaches Open from here.",
      actionProps: { children: "Open in Jira" },
      data: {
        additionalActions: reachable.map((name) => ({ id: name, props: { children: name } })),
      },
    });

    const box = rectOf(toast.raised.element());
    expect(box.left).toBeGreaterThanOrEqual(0);
    expect(box.right).toBeLessThanOrEqual(window.innerWidth);
    const buttons = toast.raised
      .getByRole("button")
      .elements()
      .filter((button) => button.getAttribute("data-slot") !== "toast-close");
    expect(buttons.map((button) => button.textContent)).toEqual(
      expect.arrayContaining([...reachable, "Open in Jira"]),
    );
    for (const button of buttons) {
      const rect = rectOf(button);
      expect(rect.left, button.textContent ?? "").toBeGreaterThanOrEqual(box.left);
      expect(rect.right, button.textContent ?? "").toBeLessThanOrEqual(box.right);
    }
  });

  it("gives a long description the toast's full width beside two buttons", async () => {
    using _styles = appStyles();
    await using toast = await raiseNarrow(panel, {
      type: "error",
      title,
      description: "The Ready for QA transition needs a comment before Jira lets the move through.",
      actionProps: { children: "Move with a comment" },
      data: { secondaryActionProps: { children: "Open in Jira" } },
    });

    const box = rectOf(toast.raised.element());
    const description = rectOf(
      toast.raised.element().querySelector("[data-slot=toast-description]"),
    );
    expect(description.width).toBeGreaterThan(box.width * 0.7);
    for (const name of ["Move with a comment", "Open in Jira"]) {
      const rect = rectOf(toast.raised.getByRole("button", { name }).element());
      expect(rect.top, name).toBeGreaterThanOrEqual(description.bottom);
      expect(rect.right, name).toBeLessThanOrEqual(box.right);
    }
  });
});

/** A Work surface that hands out its toasts, so a test raises them while time is faked. */
function Raiser({
  panel,
  onToasts,
}: {
  readonly panel: boolean;
  readonly onToasts: (toasts: ReturnType<typeof useWorkToasts>) => void;
}) {
  const anchor = useRef<HTMLDivElement>(null);
  onToasts(useWorkToasts(panel ? anchor : undefined));
  return (
    <div className="flex h-[600px] w-full flex-col">
      {panel ? <div ref={anchor} className="mt-auto h-0" /> : null}
    </div>
  );
}

const renderRaiser = async (panel: boolean) => {
  let toasts!: ReturnType<typeof useWorkToasts>;
  const screen = await render(
    <ToastProvider>
      <AnchoredToastProvider>
        <Raiser panel={panel} onToasts={(value) => (toasts = value)} />
      </AnchoredToastProvider>
    </ToastProvider>,
  );
  return {
    add: (toast: WorkToast) => act(() => void toasts.add(toast)),
    [Symbol.asyncDispose]: () => screen[Symbol.asyncDispose](),
  };
};

/** The toast titled `name`, unless it has closed or is on its way out. */
const openToast = (name: string) =>
  [...document.querySelectorAll<HTMLElement>("[role=dialog]")].find(
    (element) =>
      element.textContent?.includes(name) === true && !element.hasAttribute("data-ending-style"),
  );
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));

const moved = { type: "success", title: "PROJ-1: In Review" } as const;
const undoable = {
  ...moved,
  undo: { label: "Undo", undone: "Undone. PROJ-1 is back in To Do", run: async () => true },
} as const;

/** The toast's size, where each of its buttons sits in it, and its right edge on screen. */
const layoutOf = (toast: HTMLElement) => {
  const box = toast.getBoundingClientRect();
  const buttons = toast.querySelectorAll("button:not([data-slot=toast-close])");
  return {
    right: box.right,
    size: { width: box.width, height: box.height },
    buttons: Object.fromEntries(
      [...buttons].map((button) => {
        const { left, top, width, height } = button.getBoundingClientRect();
        return [button.textContent, { left: left - box.left, top: top - box.top, width, height }];
      }),
    ),
  };
};

describe.each([
  { where: "in the corner", panel: false },
  { where: "above the item panel", panel: true },
])("a status toast $where", ({ panel }) => {
  it("paints its title, Undo and Show where they stay from its first frame", async () => {
    using _styles = appStyles();
    await using raiser = await renderRaiser(panel);
    // Read when the toast first reaches the page, before the browser paints it; an entrance
    // transition is then at its first frame.
    let first: ReturnType<typeof layoutOf> | null = null;
    const observer = new MutationObserver(() => {
      const toast = openToast(moved.title);
      if (toast !== undefined && first === null) first = layoutOf(toast);
    });
    observer.observe(document.body, { subtree: true, childList: true });
    await raiser.add({ ...undoable, data: { secondaryActionProps: { children: "Show" } } });
    observer.disconnect();

    const painted = first!;
    expect(Object.keys(painted.buttons)).toEqual(expect.arrayContaining(["Undo", "Show"]));
    expect(painted.right).toBeLessThanOrEqual(window.innerWidth);
    const toast = openToast(moved.title)!;
    await Promise.all(document.getAnimations().map((animation) => animation.finished));
    const settled = layoutOf(toast);
    expect(painted.size).toEqual(settled.size);
    expect(painted.buttons).toEqual(settled.buttons);
  });
});

describe.each([
  { where: "in the corner", panel: false },
  { where: "above the item panel", panel: true },
])("a Work toast's time $where", ({ panel }) => {
  it("keeps a toast with Undo open past nine seconds and closes it by the eleventh", async () => {
    await using raiser = await renderRaiser(panel);
    using _timers = fakeTimers();
    await raiser.add(undoable);

    await wait(9_000);
    expect(openToast(moved.title)).toBeDefined();
    await wait(2_000);
    expect(openToast(moved.title)).toBeUndefined();
  });

  it("keeps the usual time for a toast without Undo", async () => {
    await using raiser = await renderRaiser(panel);
    using _timers = fakeTimers();
    await raiser.add({ type: "success", title: "Label removed" });

    await wait(4_000);
    expect(openToast("Label removed")).toBeDefined();
    await wait(2_000);
    expect(openToast("Label removed")).toBeUndefined();
  });

  it("starts a held toast's time only once its hold ends", async () => {
    await using raiser = await renderRaiser(panel);
    using _timers = fakeTimers();
    let end = () => {};
    const hold = new Promise<void>((resolve) => {
      end = resolve;
    });
    await raiser.add({ ...undoable, holdUntil: hold });

    await wait(15_000);
    expect(openToast(moved.title)).toBeDefined();
    await act(async () => {
      end();
      await hold;
    });
    await wait(9_000);
    expect(openToast(moved.title)).toBeDefined();
    await wait(2_000);
    expect(openToast(moved.title)).toBeUndefined();
  });

  it("holds a toast with Undo open under the pointer, then gives it the rest of its time", async () => {
    await using raiser = await renderRaiser(panel);
    using _timers = fakeTimers();
    await raiser.add(undoable);
    await wait(1_000);
    const toast = openToast(moved.title)!;
    await act(() => {
      toast.dispatchEvent(
        new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }),
      );
    });

    await wait(20_000);
    expect(openToast(moved.title)).toBeDefined();
    await act(() => {
      toast.dispatchEvent(
        new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }),
      );
    });
    await wait(8_000);
    expect(openToast(moved.title)).toBeDefined();
    await wait(1_500);
    expect(openToast(moved.title)).toBeUndefined();
  });
});

describe.each([
  { where: "in the corner", panel: false },
  { where: "above the item panel", panel: true },
])("Undo on a Work toast $where", ({ panel }) => {
  it("turns the toast into one Undone line without a button, gone in about two seconds", async () => {
    await using raiser = await renderRaiser(panel);
    using _timers = fakeTimers();
    await raiser.add(undoable);
    const undo = openToast(moved.title)!.querySelector<HTMLButtonElement>(
      "button:not([data-slot=toast-close])",
    )!;
    expect(undo.textContent).toBe("Undo");

    await act(async () => undo.click());

    expect(openToast(moved.title)).toBeUndefined();
    const undone = openToast(undoable.undo.undone)!;
    expect(undone).toBeDefined();
    expect(undone.querySelectorAll("button:not([data-slot=toast-close])")).toHaveLength(0);
    await wait(1_500);
    expect(openToast(undoable.undo.undone)).toBeDefined();
    await wait(1_000);
    expect(openToast(undoable.undo.undone)).toBeUndefined();
  });

  it("shows a disabled spinner in place of a pressed Undo until its write returns", async () => {
    await using raiser = await renderRaiser(panel);
    using _timers = fakeTimers();
    let finish!: (applied: boolean) => void;
    await raiser.add({
      ...undoable,
      undo: {
        ...undoable.undo,
        run: () =>
          new Promise<boolean>((resolve) => {
            finish = resolve;
          }),
      },
    });
    const action = () =>
      openToast(moved.title)?.querySelector<HTMLButtonElement>(
        "button:not([data-slot=toast-close])",
      );

    await act(async () => action()!.click());

    expect(action()!.disabled).toBe(true);
    expect(action()!.textContent).not.toContain("Undo");
    expect(action()!.querySelector("[role=status]")).not.toBeNull();
    await wait(20_000);
    expect(openToast(moved.title)).toBeDefined();

    await act(async () => finish(true));
    expect(openToast(moved.title)).toBeUndefined();
    expect(openToast(undoable.undo.undone)).toBeDefined();
  });
});

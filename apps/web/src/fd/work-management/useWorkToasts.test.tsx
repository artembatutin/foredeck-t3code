import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WorkItemSummary } from "@t3tools/contracts/fd/work-management";
import { isValidElement, type RefObject } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { expect, it, vi } from "vite-plus/test";

const { appWide, anchored, everRaised } = vi.hoisted(() => {
  // Every toast raised, kept past the per-test mock clearing so a test can close what others left.
  const everRaised: Array<{ readonly onClose?: () => void }> = [];
  const fakeManager = (prefix: string) => {
    let next = 0;
    return {
      add: vi.fn((toast: object) => {
        everRaised.push(toast);
        return `${prefix}-${++next}`;
      }),
      close: vi.fn((_id: string) => {}),
      update: vi.fn((_id: string, _updates: object) => {}),
    };
  };
  return { appWide: fakeManager("app"), anchored: fakeManager("anchored"), everRaised };
});
vi.mock("../../components/ui/spinner", () => ({ Spinner: () => null }));
vi.mock("../../components/ui/toast", () => ({
  toastManager: appWide,
  anchoredToastManager: anchored,
}));
const { setStatus } = vi.hoisted(() => ({
  setStatus: vi.fn(async ({ input }: { readonly input: { readonly ref: unknown } }) => ({
    _tag: "Success" as const,
    value: { ref: input.ref, revision: "r2", status: "done" },
  })),
}));
vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  const sourceGT = await (await import("gt-react/testing")).getGT();
  return { ...gt, useGT: () => sourceGT, useMessages: () => gt.mSource };
});
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => setStatus }));
vi.mock("../../lib/utils", () => ({ randomUUID: () => "release" }));
vi.mock("../../state/use-atom-query-runner", () => ({ useAtomQueryRunner: () => vi.fn() }));
vi.mock("./state", () => ({
  workCommands: { setStatus: {}, restoreResult: {} },
  workEnvironment: { detail: {} },
}));
import { Spinner } from "../../components/ui/spinner";
import { useWorkRowMarkDone } from "./useWorkRowMarkDone";
import { closeWorkToastsAbove, useWorkToasts, WorkToastAnchor } from "./useWorkToasts";

type RaisedToast = {
  readonly title?: unknown;
  readonly onClose?: () => void;
  readonly actionProps?: { readonly children?: unknown; readonly onClick?: () => unknown };
};
const raised = (manager: typeof anchored) =>
  manager.add.mock.calls.map(([toast]) => toast as RaisedToast);
// Toasts are shared across Work surfaces; close every one raised so far, as the toaster would.
const reset = () => {
  for (const toast of everRaised.splice(0)) toast.onClose?.();
  vi.clearAllMocks();
};

type WorkToasts = ReturnType<typeof useWorkToasts>;
let toasts!: WorkToasts;
const capture = (value: WorkToasts) => {
  toasts = value;
};
function Detail({ onToasts }: { readonly onToasts: (value: WorkToasts) => void }) {
  onToasts(useWorkToasts());
  return null;
}
const render = async (anchorRef: RefObject<HTMLElement | null> | null) => {
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(
      <WorkToastAnchor value={anchorRef}>
        <Detail onToasts={capture} />
      </WorkToastAnchor>,
    );
  });
  return view;
};

it("raises toasts above the item panel's anchor when one is mounted", async () => {
  reset();
  const anchor = {} as HTMLElement;
  await render({ current: anchor });

  toasts.add({ type: "success", title: "fd-7k3qa2 marked done" });

  expect(appWide.add).not.toHaveBeenCalled();
  expect(anchored.add).toHaveBeenCalledWith({
    type: "success",
    title: "fd-7k3qa2 marked done",
    data: { fadeIn: true },
    onClose: expect.any(Function),
    positionerProps: { anchor, side: "top", align: "center" },
  });
});

it("falls back to the app-wide toasts when no panel anchor is mounted", async () => {
  reset();
  await render(null);
  toasts.add({ type: "success", title: "without a panel" });
  await render({ current: null });
  toasts.add({ type: "success", title: "before the anchor mounts" });

  expect(anchored.add).not.toHaveBeenCalled();
  expect(appWide.add.mock.calls).toEqual([
    [
      {
        type: "success",
        title: "without a panel",
        data: { fadeIn: true },
        onClose: expect.any(Function),
      },
    ],
    [
      {
        type: "success",
        title: "before the anchor mounts",
        data: { fadeIn: true },
        onClose: expect.any(Function),
      },
    ],
  ]);
});

it("closes every toast the detail raised when it unmounts, and no other", async () => {
  reset();
  const anchorRef = { current: {} as HTMLElement };
  const other = await render(anchorRef);
  const otherId = toasts.add({ type: "info", title: "another item" });
  const view = await render(anchorRef);
  const first = toasts.add({ type: "success", title: "marked done" });
  const second = toasts.add({ type: "success", title: "label removed" });

  expect(anchored.close).not.toHaveBeenCalled();
  await act(async () => view.unmount());

  expect(anchored.close.mock.calls.map(([id]) => id).toSorted()).toEqual(
    [first, second].toSorted(),
  );
  expect(anchored.close).not.toHaveBeenCalledWith(otherId);
  expect(appWide.close).not.toHaveBeenCalled();
  await act(async () => other.unmount());
  expect(anchored.close).toHaveBeenLastCalledWith(otherId);
});

const environmentId = "environment" as EnvironmentId;
const rowItem = (key: string) =>
  ({
    ref: { sourceId: "source", itemId: key },
    key,
    title: key,
    revision: "r1",
    status: "todo",
  }) as unknown as WorkItemSummary;
type MarkDone = ReturnType<typeof useWorkRowMarkDone>;
let markDone!: MarkDone;
const captureMarkDone = (value: MarkDone) => {
  markDone = value;
};
function Rows({
  anchorRef,
  onMarkDone,
}: {
  readonly anchorRef: RefObject<HTMLElement | null>;
  readonly onMarkDone: (value: MarkDone) => void;
}) {
  onMarkDone(useWorkRowMarkDone({ onStale: () => {}, openItem: () => {}, toastAnchor: anchorRef }));
  return null;
}
const renderRows = async (anchorRef: RefObject<HTMLElement | null>) => {
  await act(async () => {
    create(<Rows anchorRef={anchorRef} onMarkDone={captureMarkDone} />);
  });
};

it("raises a row's Mark done above the open item panel, with the panel's Undo", async () => {
  reset();
  const anchor = {} as HTMLElement;
  await renderRows({ current: anchor });

  await act(() => markDone(environmentId, rowItem("fd-1")));

  expect(appWide.add).not.toHaveBeenCalled();
  expect(anchored.add).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "success",
      title: "fd-1 marked done",
      actionProps: expect.objectContaining({ children: "Undo" }),
      positionerProps: { anchor, side: "top", align: "center" },
    }),
  );
});

it("merges Mark done on three rows into one counted toast whose Undo undoes the last", async () => {
  reset();
  await renderRows({ current: {} as HTMLElement });

  for (const key of ["fd-1", "fd-2", "fd-3"]) {
    await act(() => markDone(environmentId, rowItem(key)));
  }

  const [first, second, third] = anchored.add.mock.results.map(({ value }) => value as string);
  expect(anchored.close.mock.calls.map(([id]) => id)).toEqual([first, second]);
  expect(third).toBeDefined();
  const last = raised(anchored).at(-1)!;
  expect(last.title).toBe("3 items marked done");
  expect(last.actionProps?.children).toBe("Undo last");

  setStatus.mockClear();
  await act(async () => {
    await last.actionProps?.onClick?.();
  });
  expect(setStatus).toHaveBeenCalledTimes(1);
  expect(setStatus.mock.calls[0]![0]).toMatchObject({
    input: { ref: rowItem("fd-3").ref, status: "todo", restoreRelease: "release" },
  });
});

it("counts afresh once the counted toast closes, and leaves other kinds alone", async () => {
  reset();
  await renderRows({ current: {} as HTMLElement });
  await act(() => markDone(environmentId, rowItem("fd-1")));
  await act(() => markDone(environmentId, rowItem("fd-2")));
  raised(anchored).at(-1)!.onClose?.();

  await act(() => markDone(environmentId, rowItem("fd-3")));
  expect(raised(anchored).at(-1)!.title).toBe("fd-3 marked done");

  await render({ current: {} as HTMLElement });
  toasts.add({ type: "success", title: "label removed" }, { kind: "other", counted: () => ({}) });
  toasts.add({ type: "success", title: "no kind" });
  expect(anchored.close).toHaveBeenCalledTimes(1);
});

const undo = { label: "Undo", undone: "Undone.", run: async () => true };

it("gives a toast with Undo ten seconds, and leaves others to the toaster's time", async () => {
  reset();
  await render({ current: {} as HTMLElement });

  toasts.add({ type: "success", title: "label removed", undo });
  toasts.add({ type: "error", title: "Could not move", actionProps: {} });

  const [withUndo, without] = raised(anchored) as Array<Record<string, unknown>>;
  expect(withUndo).toMatchObject({ timeout: 10_000 });
  expect(withUndo).not.toHaveProperty("undo");
  expect(without).not.toHaveProperty("timeout");
});

it("gives a row's Mark done toast, counted or not, ten seconds", async () => {
  reset();
  await renderRows({ current: {} as HTMLElement });
  for (const key of ["fd-1", "fd-2"]) {
    await act(() => markDone(environmentId, rowItem(key)));
  }
  expect(raised(anchored).map((toast) => (toast as { timeout?: number }).timeout)).toEqual([
    10_000, 10_000,
  ]);
});

it("starts a held toast's time once its hold ends, unless it closed first", async () => {
  reset();
  await render({ current: {} as HTMLElement });
  let end = () => {};
  const hold = new Promise<void>((resolve) => {
    end = resolve;
  });
  const id = toasts.add({ type: "success", title: "moved", undo, holdUntil: hold });
  const closed = toasts.add({ type: "success", title: "closed", holdUntil: hold });
  raised(anchored).at(-1)!.onClose?.();

  expect(raised(anchored)[0]).toMatchObject({ timeout: 0 });
  expect(raised(anchored)[0]).not.toHaveProperty("holdUntil");
  await act(async () => {
    await Promise.resolve();
  });
  expect(anchored.update).not.toHaveBeenCalled();

  await act(async () => {
    end();
    await hold;
  });
  expect(anchored.update.mock.calls).toEqual([[id, { timeout: 10_000 }]]);
  expect(anchored.update).not.toHaveBeenCalledWith(closed, expect.anything());
});

it("closes the toasts raised above a panel once it leaves, and no other", async () => {
  reset();
  const panel = {} as HTMLElement;
  await render({ current: panel });
  const above = toasts.add({ type: "success", title: "above the panel" });
  await render({ current: {} as HTMLElement });
  toasts.add({ type: "success", title: "above another panel" });

  closeWorkToastsAbove(panel);

  expect(anchored.close.mock.calls).toEqual([[above]]);
});

/** An Undo whose write the test finishes, with the toast it was raised on. */
const pendingUndo = async () => {
  reset();
  await render({ current: {} as HTMLElement });
  let finish!: (applied: boolean) => void;
  const run = vi.fn(
    () =>
      new Promise<boolean>((resolve) => {
        finish = resolve;
      }),
  );
  const id = toasts.add({
    type: "success",
    title: "fd-kbb0y6: Cancelled",
    undo: { label: "Undo", undone: "Undone. fd-kbb0y6 is back in Backlog", run },
  });
  const original = raised(anchored)[0]!;
  expect(original.actionProps?.children).toBe("Undo");
  return { id, original, run, finish: (applied: boolean) => act(async () => finish(applied)) };
};

it("puts a disabled spinner in place of a pressed Undo, and keeps the toast open until the write returns", async () => {
  const { id, original, run, finish } = await pendingUndo();

  await act(async () => {
    original.actionProps?.onClick?.();
  });

  expect(run).toHaveBeenCalledTimes(1);
  expect(anchored.close).not.toHaveBeenCalled();
  expect(anchored.add).toHaveBeenCalledTimes(1);
  const [updatedId, update] = anchored.update.mock.calls.at(-1)! as [
    string,
    { timeout?: number; actionProps?: { children?: unknown; disabled?: boolean } },
  ];
  expect(updatedId).toBe(id);
  expect(update.timeout).toBe(0);
  expect(update.actionProps?.disabled).toBe(true);
  expect(update.actionProps).not.toHaveProperty("onClick");
  const children = update.actionProps?.children;
  expect(isValidElement(children) && children.type).toBe(Spinner);

  await finish(true);
  expect(anchored.close.mock.calls).toEqual([[id]]);
});

it("closes a toast whose Undo write failed outright, raising no Undone line", async () => {
  reset();
  await render({ current: {} as HTMLElement });
  const id = toasts.add({
    type: "success",
    title: "fd-kbb0y6: Cancelled",
    undo: { label: "Undo", undone: "Undone.", run: () => Promise.reject(new Error("offline")) },
  });
  await act(async () => {
    raised(anchored)[0]!.actionProps?.onClick?.();
  });
  expect(anchored.close.mock.calls).toEqual([[id]]);
  expect(anchored.add).toHaveBeenCalledTimes(1);
});

it("replaces an applied Undo's toast with one line saying what was undone, for two seconds", async () => {
  const { id, original, finish } = await pendingUndo();
  await act(async () => {
    original.actionProps?.onClick?.();
  });
  await finish(true);

  expect(anchored.close.mock.calls).toEqual([[id]]);
  const shown = raised(anchored) as Array<Record<string, unknown>>;
  expect(shown).toHaveLength(2);
  expect(shown[1]).toMatchObject({
    type: "success",
    title: "Undone. fd-kbb0y6 is back in Backlog",
    timeout: 2_000,
  });
  expect(shown[1]).not.toHaveProperty("actionProps");
});

it("raises no Undone line when the Undo was not applied", async () => {
  const { id, original, finish } = await pendingUndo();
  await act(async () => {
    original.actionProps?.onClick?.();
  });
  await finish(false);

  expect(anchored.close.mock.calls).toEqual([[id]]);
  expect(anchored.add).toHaveBeenCalledTimes(1);
});

it("replaces a row's Mark done toast, once Undo puts the item back, with an Undone line", async () => {
  reset();
  await renderRows({ current: {} as HTMLElement });
  await act(() => markDone(environmentId, rowItem("fd-1")));
  const [doneId] = anchored.add.mock.results.map(({ value }) => value as string);

  await act(async () => {
    raised(anchored)[0]!.actionProps?.onClick?.();
  });

  expect(anchored.close.mock.calls).toEqual([[doneId]]);
  expect(raised(anchored).map((toast) => toast.title)).toEqual([
    "fd-1 marked done",
    "Undone. fd-1 is back in To do",
  ]);
  expect(raised(anchored)[1]).not.toHaveProperty("actionProps");
});

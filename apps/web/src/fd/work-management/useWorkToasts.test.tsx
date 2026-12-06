import { type RefObject } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { expect, it, vi } from "vite-plus/test";

const { appWide, anchored } = vi.hoisted(() => {
  const fakeManager = (prefix: string) => {
    let next = 0;
    return {
      add: vi.fn((_toast: object) => `${prefix}-${++next}`),
      close: vi.fn((_id: string) => {}),
    };
  };
  return { appWide: fakeManager("app"), anchored: fakeManager("anchored") };
});
vi.mock("../../components/ui/toast", () => ({
  toastManager: appWide,
  anchoredToastManager: anchored,
}));
import { useWorkToasts, WorkToastAnchor } from "./useWorkToasts";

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
  vi.clearAllMocks();
  const anchor = {} as HTMLElement;
  await render({ current: anchor });

  toasts.add({ type: "success", title: "fd-7k3qa2 marked done" });

  expect(appWide.add).not.toHaveBeenCalled();
  expect(anchored.add).toHaveBeenCalledWith({
    type: "success",
    title: "fd-7k3qa2 marked done",
    positionerProps: { anchor, side: "top", align: "center" },
  });
});

it("falls back to the app-wide toasts when no panel anchor is mounted", async () => {
  vi.clearAllMocks();
  await render(null);
  toasts.add({ type: "success", title: "without a panel" });
  await render({ current: null });
  toasts.add({ type: "success", title: "before the anchor mounts" });

  expect(anchored.add).not.toHaveBeenCalled();
  expect(appWide.add.mock.calls).toEqual([
    [{ type: "success", title: "without a panel" }],
    [{ type: "success", title: "before the anchor mounts" }],
  ]);
});

it("closes every toast the detail raised when it unmounts, and no other", async () => {
  vi.clearAllMocks();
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

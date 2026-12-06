import { expect, it, vi } from "vite-plus/test";

import { removeWorkLabel } from "./removeWorkLabel";

const setup = (outcome: { _tag: "success"; value: null } | { _tag: "failed"; message: string }) => {
  const changeLabels = vi.fn(
    async (_patch: { add: ReadonlyArray<string>; remove: ReadonlyArray<string> }) => outcome,
  );
  const add = vi.fn((_toast: object) => "toast-1");
  const remove = () =>
    removeWorkLabel({
      label: "bug",
      title: "fd-7k3qa2: label bug removed",
      undoLabel: "Undo",
      changeLabels,
      toasts: { add },
    });
  return { changeLabels, add, remove };
};

it("removes the label, then offers an Undo that adds back only that label", async () => {
  const { changeLabels, add, remove } = setup({ _tag: "success", value: null });

  await remove();

  expect(changeLabels.mock.calls).toEqual([[{ add: [], remove: ["bug"] }]]);
  expect(add).toHaveBeenCalledTimes(1);
  const toast = add.mock.calls[0]![0] as {
    type: string;
    title: string;
    actionProps: { children: string; onClick: () => void };
  };
  expect(toast).toMatchObject({
    type: "success",
    title: "fd-7k3qa2: label bug removed",
    actionProps: { children: "Undo" },
  });

  toast.actionProps.onClick();
  expect(changeLabels).toHaveBeenLastCalledWith({ add: ["bug"], remove: [] });
});

it("raises no toast when removing the label fails", async () => {
  const { add, remove } = setup({ _tag: "failed", message: "denied" });

  await expect(remove()).resolves.toEqual({ _tag: "failed", message: "denied" });
  expect(add).not.toHaveBeenCalled();
});

import type { FactoryFleetRow } from "@t3tools/client-runtime/fd/factory";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import type { ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vite-plus/test";

// GT is initialized only in the browser; this resolves its hooks to English like `m()` does.
vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  const sourceGT = await (await import("gt-react/testing")).getGT();
  const passthrough = ({ children }: { children?: unknown }) => children ?? null;
  return { ...gt, useGT: () => sourceGT, useMessages: () => gt.mSource, T: passthrough };
});
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => [] }));
vi.mock("../../state/entities", () => ({ useServerConfigs: () => new Map() }));
vi.mock("../../state/server", () => ({ providersIgnoringCheckedAtAtom: () => null }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("../settings-model-picker", () => ({ SettingsModelPicker: () => null }));
vi.mock("./state", () => ({ factoryEnvironment: { runOnModel: "runOnModel" } }));
vi.mock("../../components/ui/button", () => ({
  Button: (props: object) => <button {...props} />,
}));
vi.mock("../../components/ui/alert-dialog", () => {
  const Part = ({ children }: { children: ReactNode }) => <>{children}</>;
  return {
    AlertDialog: ({ open, children }: { open: boolean; children: ReactNode }) =>
      open ? <div role="alertdialog">{children}</div> : null,
    AlertDialogPopup: Part,
    AlertDialogHeader: Part,
    AlertDialogFooter: Part,
    AlertDialogTitle: Part,
    AlertDialogDescription: Part,
    AlertDialogClose: ({ children }: { children: ReactNode }) => <button>{children}</button>,
  };
});

import { FactoryRunOnModelDialog } from "./FactoryRunOnModelDialog";

const row = {
  environmentId: EnvironmentId.make("env-1"),
  deliveryId: FactoryDeliveryId.make("delivery-a"),
  projectId: ProjectId.make("p1"),
  itemKey: "fd-7k3qa2",
  title: "Item",
  limitedModel: { instanceId: "instance-a", model: "model-a" },
} as unknown as FactoryFleetRow;

let view: ReactTestRenderer | undefined;
afterEach(() => {
  act(() => view?.unmount());
  view = undefined;
});

const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");

it("closes with Cancel, since closing only leaves the stage waiting", () => {
  act(() => {
    view = create(
      <FactoryRunOnModelDialog row={row} open onOpenChange={() => {}} onError={() => {}} />,
    );
  });
  const labels = view!.root.findAllByType("button").map(textOf);
  expect(labels).toEqual(["Cancel", "Run on this model"]);
});

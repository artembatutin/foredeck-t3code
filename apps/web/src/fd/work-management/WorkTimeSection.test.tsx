import { cloneElement, type ReactElement, type ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  const sourceGT = await (await import("gt-react/testing")).getGT();
  const passthrough = ({ children }: { children?: unknown }) => children ?? null;
  return { ...gt, useGT: () => sourceGT, T: passthrough, Var: passthrough };
});
vi.mock("../../components/ui/button", () => ({
  Button: ({ render: _render, ...props }: { render?: unknown }) => <button {...props} />,
}));
vi.mock("../../components/ui/alert-dialog", () => {
  const Pass = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    AlertDialog: ({ open, children }: { open: boolean; children?: ReactNode }) =>
      open ? <div role="alertdialog">{children}</div> : null,
    AlertDialogClose: ({ render, children }: { render: ReactElement; children?: ReactNode }) =>
      cloneElement(render, {}, children),
    AlertDialogDescription: Pass,
    AlertDialogFooter: Pass,
    AlertDialogHeader: Pass,
    AlertDialogPopup: Pass,
    AlertDialogTitle: Pass,
  };
});
const command = vi.hoisted(() => vi.fn());
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => command }));
vi.mock("../list-rows", () => ({ FdRelativeTime: () => null }));
vi.mock("./state", () => ({ useWorkWritable: () => true, workCommands: {} }));
vi.mock("./useWorkToasts", () => ({ useWorkToasts: () => ({ add: vi.fn() }) }));
vi.mock("./WorkPanelSection", () => ({
  WorkPanelSection: ({ children }: { children?: ReactNode }) => <section>{children}</section>,
}));
import { WorkTimeSection } from "./WorkTimeSection";

const textOf = (node: ReactTestInstance): string =>
  node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");
const button = (root: ReactTestInstance, name: string) =>
  root.find(
    (node) =>
      node.type === "button" && (textOf(node) === name || node.props["aria-label"] === name),
  );

let view!: ReactTestRenderer;
afterEach(async () => {
  await act(async () => view.unmount());
  command.mockReset();
});

it("says a work log delete is running and lets neither button be pressed until it ends", async () => {
  let finish!: (value: unknown) => void;
  command.mockReturnValue(new Promise((resolve) => (finish = resolve)));
  await act(async () => {
    view = create(
      <WorkTimeSection
        environmentId={EnvironmentId.make("env")}
        itemKey="PROJ-4"
        itemRef={{
          sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
          itemId: WorkItemId.make("PROJ-4"),
        }}
        time={{
          originalEstimate: null,
          originalEstimateSeconds: null,
          timeSpent: "1h",
          timeSpentSeconds: 3600,
          remaining: null,
          remainingSeconds: null,
          logs: [
            {
              id: "log1",
              author: null,
              timeSpent: "1h",
              seconds: 3600,
              startedAt: "2026-12-10T10:00:00.000Z",
              note: "",
              mine: true,
            },
          ],
          logsTruncated: false,
        }}
      />,
    );
  });
  await act(async () => button(view.root, "Delete 1h work log").props.onClick());
  const dialog = () => view.root.find((node) => node.props.role === "alertdialog");
  expect(button(dialog(), "Keep it").props.disabled).toBe(false);
  await act(async () => button(dialog(), "Delete").props.onClick());
  expect(button(dialog(), "Deleting…").props.disabled).toBe(true);
  expect(button(dialog(), "Keep it").props.disabled).toBe(true);
  await act(async () => finish({ _tag: "Success", value: undefined }));
  expect(view.root.findAll((node) => node.props.role === "alertdialog")).toHaveLength(0);
});

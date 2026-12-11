import { cloneElement, type ReactElement, type ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts";
import { WorkSourceId, type WorkVersion } from "@t3tools/contracts/fd/work-management";

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  // GT's testing entry renders the English source with no provider and no React.
  const sourceGT = await (await import("gt-react/testing")).getGT();
  const passthrough = ({ children }: { children?: unknown }) => children ?? null;
  return { ...gt, useGT: () => sourceGT, T: passthrough, Var: passthrough };
});
vi.mock("../../components/ui/button", () => ({
  Button: ({ render: _render, ...props }: { render?: unknown }) => <button {...props} />,
}));
vi.mock("../../components/ui/input", () => ({ Input: (props: object) => <input {...props} /> }));
vi.mock("../../components/ui/alert-dialog", () => {
  const Pass = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    AlertDialog: ({ open, children }: { open: boolean; children?: ReactNode }) =>
      open ? <div role="alertdialog">{children}</div> : null,
    AlertDialogClose: ({ render, children }: { render: ReactElement; children?: ReactNode }) =>
      cloneElement(render, {}, children),
    AlertDialogDescription: ({ children }: { children?: ReactNode }) => <p>{children}</p>,
    AlertDialogFooter: Pass,
    AlertDialogHeader: Pass,
    AlertDialogPopup: Pass,
    AlertDialogTitle: Pass,
  };
});
vi.mock("../../components/ui/dialog", () => {
  const Pass = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    Dialog: ({ open, children }: { open: boolean; children?: ReactNode }) =>
      open ? <div role="dialog">{children}</div> : null,
    DialogClose: Pass,
    DialogFooter: Pass,
    DialogHeader: Pass,
    DialogPanel: Pass,
    DialogPopup: Pass,
    DialogTitle: Pass,
  };
});
vi.mock("../../components/ui/radio-group", () => ({
  RadioGroup: (props: { children?: ReactNode }) => <div role="radiogroup" {...props} />,
  Radio: ({ value }: { value: string }) => <i data-radio={value} />,
}));
const world = vi.hoisted(() => ({
  versions: [] as Array<WorkVersion>,
  progress: { total: 5, open: 2 } as { total: number; open: number },
  writable: true,
  updateVersion: vi.fn(),
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (data: unknown) => ({ data, error: null }),
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => world.updateVersion }));
vi.mock("./state", () => ({
  useWorkSupport: () => new Map([["environment", { features: new Set(["versions.release"]) }]]),
  useWorkWritable: () => world.writable,
  workCommands: { updateVersion: {} },
  workEnvironment: {
    versions: () => ({ versions: world.versions }),
    versionProgress: () => world.progress,
  },
}));
import { WorkVersionLine } from "./WorkVersionLine";

const environmentId = EnvironmentId.make("environment");
const sourceId = WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4");
const version = (id: string, name: string, patch: Partial<WorkVersion> = {}): WorkVersion => ({
  id,
  name,
  releaseDate: null,
  released: false,
  archived: false,
  ...patch,
});

const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
const buttons = (view: ReactTestRenderer) =>
  view.root.findAll((node) => node.type === "button").map((node) => textOf(node));
const press = (view: ReactTestRenderer, text: string) =>
  act(async () =>
    view.root.find((node) => node.type === "button" && textOf(node) === text).props.onClick(),
  );
/** Presses `text` in the open confirmation, not the line's own button of the same name. */
const confirm = (view: ReactTestRenderer, text: string) =>
  act(async () =>
    view.root
      .findByProps({ role: "alertdialog" })
      .find((node) => node.type === "button" && textOf(node) === text)
      .props.onClick(),
  );
const sent = () => world.updateVersion.mock.calls.map(([call]) => call.input as unknown);

let views: Array<ReactTestRenderer> = [];
const onRenamed = vi.fn();
const render = async (name = "1.4") => {
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(
      <WorkVersionLine
        environmentId={environmentId}
        sourceId={sourceId}
        name={name}
        onRenamed={onRenamed}
      />,
    );
  });
  views.push(view);
  return view;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 10, 12));
  world.versions = [
    version("200", "1.3", { released: true, releaseDate: "2026-11-01" }),
    version("201", "1.4"),
    version("202", "1.5"),
    version("199", "0.9", { released: true, archived: true }),
  ];
  world.progress = { total: 5, open: 2 };
  world.writable = true;
  world.updateVersion.mockImplementation(async ({ input }: { input: { versionId: string } }) => ({
    _tag: "Success",
    value: world.versions.find((entry) => entry.id === input.versionId),
  }));
});

afterEach(async () => {
  await act(async () => {
    for (const view of views) view.unmount();
  });
  views = [];
  vi.useRealTimers();
  vi.resetAllMocks();
});

it("names the version, its release date and how many of its items are done", async () => {
  const view = await render();
  const line = textOf(view.root.findByProps({ role: "group" }));
  expect(line).toContain("1.4");
  expect(line).toContain("No release date");
  expect(line).toContain("3 of 5 done");
  expect(buttons(view)).toEqual(["Edit", "Release"]);
});

it("asks before releasing, naming the open items, and moves them to the version chosen", async () => {
  const view = await render();
  await press(view, "Release");
  const dialog = view.root.findByProps({ role: "alertdialog" });
  expect(textOf(dialog)).toContain("2 items are still open.");
  expect(textOf(dialog)).toContain("Its release date becomes today.");
  const group = view.root.findByProps({ role: "radiogroup" });
  expect(textOf(group).split(/(?=Move|Leave)/)).toEqual(["Move them to 1.5", "Leave them in 1.4"]);
  expect(group.props.value).toBe("202");
  expect(sent()).toEqual([]);
  await confirm(view, "Release");
  expect(sent()).toEqual([
    { sourceId, versionId: "201", released: true, releaseDate: "2026-12-10", moveOpenTo: "202" },
  ]);
});

it("releases leaving the open items where they are when asked to", async () => {
  world.versions = world.versions.map((entry) =>
    entry.id === "201" ? { ...entry, releaseDate: "2026-12-24" } : entry,
  );
  const view = await render();
  await press(view, "Release");
  expect(textOf(view.root.findByProps({ role: "alertdialog" }))).not.toContain("becomes today");
  await act(async () => view.root.findByProps({ role: "radiogroup" }).props.onValueChange(""));
  await confirm(view, "Release");
  expect(sent()).toEqual([{ sourceId, versionId: "201", released: true }]);
});

it("releases a version whose items are all done without asking where they go", async () => {
  world.progress = { total: 5, open: 0 };
  const view = await render();
  await press(view, "Release");
  expect(textOf(view.root.findByProps({ role: "alertdialog" }))).toContain(
    "All of its items are done.",
  );
  expect(view.root.findAll((node) => node.props.role === "radiogroup")).toEqual([]);
  await confirm(view, "Release");
  expect(sent()).toEqual([
    { sourceId, versionId: "201", released: true, releaseDate: "2026-12-10" },
  ]);
});

it("unreleases a released version", async () => {
  const view = await render("1.3");
  expect(textOf(view.root.findByProps({ role: "group" }))).toContain("Released 2026-11-01");
  expect(buttons(view)).toEqual(["Edit", "Unrelease"]);
  await press(view, "Unrelease");
  expect(view.root.findAllByProps({ role: "alertdialog" })).toHaveLength(1);
  await confirm(view, "Unrelease");
  expect(sent()).toEqual([{ sourceId, versionId: "200", released: false }]);
});

const dialogButtons = (view: ReactTestRenderer) =>
  view.root
    .findByProps({ role: "alertdialog" })
    .findAll((node) => node.type === "button")
    .map((node) => ({ text: textOf(node), disabled: node.props.disabled === true }));

it("reads Releasing… with both buttons disabled while the release runs", async () => {
  let answer!: (value: unknown) => void;
  world.updateVersion.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  const view = await render();
  await press(view, "Release");
  expect(dialogButtons(view)).toEqual([
    { text: "Cancel", disabled: false },
    { text: "Release", disabled: false },
  ]);
  await confirm(view, "Release");
  expect(dialogButtons(view)).toEqual([
    { text: "Cancel", disabled: true },
    { text: "Releasing…", disabled: true },
  ]);
  await act(async () => answer({ _tag: "Success", value: world.versions[1] }));
  expect(view.root.findAllByProps({ role: "alertdialog" })).toEqual([]);
});

it("reads Unreleasing… with both buttons disabled while the unrelease runs", async () => {
  let answer!: (value: unknown) => void;
  world.updateVersion.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  const view = await render("1.3");
  await press(view, "Unrelease");
  await confirm(view, "Unrelease");
  expect(dialogButtons(view)).toEqual([
    { text: "Cancel", disabled: true },
    { text: "Unreleasing…", disabled: true },
  ]);
  await act(async () => answer({ _tag: "Success", value: world.versions[0] }));
  expect(view.root.findAllByProps({ role: "alertdialog" })).toEqual([]);
});

it("renames a version and changes its release date, following the new name", async () => {
  world.updateVersion.mockImplementation(async () => ({
    _tag: "Success",
    value: version("201", "1.4.1", { releaseDate: "2027-01-15" }),
  }));
  const view = await render();
  await press(view, "Edit");
  await act(async () =>
    view.root.findByProps({ "aria-label": "Version name" }).props.onChange({
      target: { value: " 1.4.1 " },
    }),
  );
  await act(async () =>
    view.root.findByProps({ "aria-label": "Release date" }).props.onChange({
      target: { value: "2027-01-15" },
    }),
  );
  await act(async () => view.root.findByType("form").props.onSubmit({ preventDefault() {} }));
  expect(sent()).toEqual([
    { sourceId, versionId: "201", name: "1.4.1", releaseDate: "2027-01-15" },
  ]);
  expect(onRenamed).toHaveBeenCalledWith("1.4.1");
});

it("shows a connection without Work write access the line without its buttons", async () => {
  world.writable = false;
  const view = await render();
  expect(textOf(view.root.findByProps({ role: "group" }))).toContain("3 of 5 done");
  expect(buttons(view)).toEqual([]);
});

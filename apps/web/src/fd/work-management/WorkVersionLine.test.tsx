import { cloneElement, type ReactElement, type ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import { WorkSourceId, type WorkVersion } from "@t3tools/contracts/fd/work-management";

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  // GT's testing entry renders the English source with no provider and no React.
  const sourceGT = await (await import("gt-react/testing")).getGT();
  const passthrough = ({ children }: { children?: unknown }) => children ?? null;
  return {
    ...gt,
    useGT: () => sourceGT,
    useLocale: () => "en-GB",
    T: passthrough,
    Var: passthrough,
  };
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
vi.mock("../../components/ui/checkbox", () => ({
  Checkbox: (props: object) => <input type="checkbox" {...props} />,
}));
vi.mock("../../components/ui/combobox", () => {
  const Pass = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    Combobox: (props: { children?: ReactNode }) => <div role="listbox" {...props} />,
    ComboboxEmpty: Pass,
    ComboboxInput: (props: object) => <input {...props} />,
    ComboboxItem: Pass,
    ComboboxList: () => null,
    ComboboxPopup: Pass,
    useComboboxFilter: () => ({ contains: () => true }),
  };
});
const world = vi.hoisted(() => ({
  versions: [] as Array<WorkVersion>,
  progress: { total: 5, open: 2 } as { total: number; open: number },
  /** When the progress shown was read. */
  readAt: 0,
  writable: true,
  updateVersion: vi.fn(),
  toasts: [] as Array<{
    title: string;
    description?: string;
    undo?: { undone: string; run: () => Promise<boolean> };
  }>,
}));
vi.mock("./useWorkToasts", () => ({
  useWorkToasts: () => ({
    add: (toast: (typeof world.toasts)[number]) => world.toasts.push(toast),
  }),
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (data: unknown) => ({ data, error: null, dataUpdatedAt: world.readAt }),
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
import { withStatusVersionCounts, withVersionCounts } from "./versionCounts";
import { WorkVersionLine, WorkVersionLines } from "./WorkVersionLine";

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
/** The input a visible label names, found through the label's `htmlFor`. */
const field = (view: ReactTestRenderer, label: string) => {
  const { htmlFor } = view.root.find(
    (node) => node.type === "label" && textOf(node) === label,
  ).props;
  expect(htmlFor).toBeTruthy();
  return view.root.find((node) => node.type === "input" && node.props.id === htmlFor);
};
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
  // Read after any write an earlier test settled.
  world.readAt = new Date(2026, 11, 11).getTime();
  world.writable = true;
  world.toasts = [];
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

const dialogButtons = (view: ReactTestRenderer) =>
  view.root
    .findByProps({ role: "alertdialog" })
    .findAll((node) => node.type === "button")
    .map((node) => ({ text: textOf(node), disabled: node.props.disabled === true }));

const options = (view: ReactTestRenderer): ReadonlyArray<WorkVersion> =>
  view.root.findByProps({ role: "listbox" }).props.items;
const choices = (view: ReactTestRenderer) =>
  view.root
    .findByProps({ role: "radiogroup" })
    .findAllByType("label")
    .map((node) => textOf(node));
const setDate = (view: ReactTestRenderer, value: string) =>
  act(async () =>
    view.root
      .findByProps({ role: "alertdialog" })
      .findByProps({ "aria-label": "Release date" })
      .props.onChange({ target: { value } }),
  );

it("releases an undated version today, leaving its open items, when nothing is changed", async () => {
  const view = await render();
  await press(view, "Release");
  const dialog = view.root.findByProps({ role: "alertdialog" });
  expect(textOf(dialog)).toContain("2 items are still open.");
  expect(dialog.findByProps({ "aria-label": "Release date" }).props.value).toBe("2026-12-10");
  expect(choices(view)).toEqual(["Leave them in this version", "Move them to"]);
  expect(view.root.findByProps({ role: "radiogroup" }).props.value).toBe("leave");
  expect(sent()).toEqual([]);
  await confirm(view, "Release");
  expect(sent()).toEqual([
    { sourceId, versionId: "201", released: true, releaseDate: "2026-12-10" },
  ]);
});

it("releases on the version's own date when it has one", async () => {
  world.versions = world.versions.map((entry) =>
    entry.id === "201" ? { ...entry, releaseDate: "2026-12-24" } : entry,
  );
  const view = await render();
  await press(view, "Release");
  await confirm(view, "Release");
  expect(sent()).toEqual([
    { sourceId, versionId: "201", released: true, releaseDate: "2026-12-24" },
  ]);
});

it("releases on the date chosen, moving the open items to the version picked", async () => {
  world.versions = [...world.versions, version("203", "1.6"), version("204", "2.0")];
  const view = await render();
  await press(view, "Release");
  await setDate(view, "2026-12-08");
  const picker = view.root.findByProps({ role: "listbox" });
  await act(async () =>
    picker.props.onValueChange(options(view).find((entry) => entry.id === "204")),
  );
  expect(view.root.findByProps({ role: "radiogroup" }).props.value).toBe("move");
  await confirm(view, "Release");
  expect(sent()).toEqual([
    { sourceId, versionId: "201", released: true, releaseDate: "2026-12-08", moveOpenTo: "204" },
  ]);
});

it("starts with no version picked to move the open items to", async () => {
  const view = await render();
  await press(view, "Release");
  expect(view.root.findByProps({ role: "listbox" }).props.value).toBeNull();
});

it("keeps Release disabled when Move is chosen before a version is picked", async () => {
  const view = await render();
  await press(view, "Release");
  await act(async () => view.root.findByProps({ role: "radiogroup" }).props.onValueChange("move"));
  expect(dialogButtons(view)).toEqual([
    { text: "Cancel", disabled: false },
    { text: "Release", disabled: true },
  ]);
});

it("offers two choices and one picker however many versions the project has", async () => {
  world.versions = [
    ...world.versions,
    ...Array.from({ length: 60 }, (_, index) => version(`3${index}`, `3.${index}`)),
  ];
  const view = await render();
  await press(view, "Release");
  expect(choices(view)).toEqual(["Leave them in this version", "Move them to"]);
  expect(view.root.findAll((node) => node.type === "i")).toHaveLength(2);
  expect(view.root.findAllByProps({ role: "listbox" })).toHaveLength(1);
  expect(options(view)).toHaveLength(61);
});

it("does not release with the date cleared", async () => {
  const view = await render();
  await press(view, "Release");
  await setDate(view, "");
  expect(dialogButtons(view)).toEqual([
    { text: "Cancel", disabled: false },
    { text: "Release", disabled: true },
  ]);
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

const clearBox = (view: ReactTestRenderer) =>
  view.root.findByProps({ role: "alertdialog" }).findByProps({ type: "checkbox" });

it("offers to clear a date it did not set, unticked, and keeps the date by default", async () => {
  const view = await render("1.3");
  await press(view, "Unrelease");
  expect(textOf(view.root.findByProps({ role: "alertdialog" }))).toContain(
    "Clear its release date",
  );
  expect(clearBox(view).props.checked).toBe(false);
  await confirm(view, "Unrelease");
  expect(sent()).toEqual([{ sourceId, versionId: "200", released: false }]);
});

it("clears the release date on unrelease when the box is ticked", async () => {
  const view = await render("1.3");
  await press(view, "Unrelease");
  await act(async () => clearBox(view).props.onCheckedChange(true));
  await confirm(view, "Unrelease");
  expect(sent()).toEqual([{ sourceId, versionId: "200", released: false, releaseDate: null }]);
});

it("ticks Clear its release date for a version it dated on release", async () => {
  const view = await render();
  await press(view, "Release");
  await confirm(view, "Release");
  world.versions = world.versions.map((entry) =>
    entry.id === "201" ? { ...entry, released: true, releaseDate: "2026-12-10" } : entry,
  );
  await act(async () =>
    view.update(
      <WorkVersionLine
        environmentId={environmentId}
        sourceId={sourceId}
        name="1.4"
        onRenamed={onRenamed}
      />,
    ),
  );
  await press(view, "Unrelease");
  expect(clearBox(view).props.checked).toBe(true);
  await confirm(view, "Unrelease");
  expect(sent()).toEqual([
    { sourceId, versionId: "201", released: true, releaseDate: "2026-12-10" },
    { sourceId, versionId: "201", released: false, releaseDate: null },
  ]);
});

it("does not tick Clear its release date for a version that kept its own date", async () => {
  world.versions = world.versions.map((entry) =>
    entry.id === "201" ? { ...entry, releaseDate: "2026-12-24" } : entry,
  );
  const view = await render();
  await press(view, "Release");
  await confirm(view, "Release");
  world.versions = world.versions.map((entry) =>
    entry.id === "201" ? { ...entry, released: true } : entry,
  );
  await act(async () =>
    view.update(
      <WorkVersionLine
        environmentId={environmentId}
        sourceId={sourceId}
        name="1.4"
        onRenamed={onRenamed}
      />,
    ),
  );
  await press(view, "Unrelease");
  expect(clearBox(view).props.checked).toBe(false);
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
  await act(async () => field(view, "Name").props.onChange({ target: { value: " 1.4.1 " } }));
  await act(async () =>
    field(view, "Release date").props.onChange({ target: { value: "2027-01-15" } }),
  );
  await act(async () => view.root.findByType("form").props.onSubmit({ preventDefault() {} }));
  expect(sent()).toEqual([
    { sourceId, versionId: "201", name: "1.4.1", releaseDate: "2027-01-15" },
  ]);
  expect(onRenamed).toHaveBeenCalledWith("1.4.1");
});

it("labels the edit fields with visible text tied to their inputs", async () => {
  world.versions = [version("201", "1.4", { releaseDate: "2027-01-10" })];
  const view = await render();
  await press(view, "Edit");
  expect(field(view, "Name").props.value).toBe("1.4");
  expect(field(view, "Release date").props).toMatchObject({ type: "date", value: "2027-01-10" });
  expect(field(view, "Name").props.id).not.toBe(field(view, "Release date").props.id);
});

it("shows a connection without Work write access the line without its buttons", async () => {
  world.writable = false;
  const view = await render();
  expect(textOf(view.root.findByProps({ role: "group" }))).toContain("3 of 5 done");
  expect(buttons(view)).toEqual([]);
});

it("answers a release with a toast whose Undo unreleases it with the date it had", async () => {
  world.updateVersion.mockImplementation(async ({ input }: { input: { versionId: string } }) => ({
    _tag: "Success",
    value: version(input.versionId, "1.4", { released: true, releaseDate: "2026-12-10" }),
  }));
  const view = await render();
  await press(view, "Release");
  await confirm(view, "Release");
  const [toast] = world.toasts;
  expect(world.toasts).toHaveLength(1);
  expect(toast?.title).toBe("Released 1.4, 10 Dec");
  let applied: boolean | undefined;
  await act(async () => {
    applied = await toast?.undo?.run();
  });
  expect(applied).toBe(true);
  expect(toast?.undo?.undone).toBe("Undone. 1.4 is unreleased again");
  expect(sent()).toEqual([
    { sourceId, versionId: "201", released: true, releaseDate: "2026-12-10" },
    { sourceId, versionId: "201", released: false, releaseDate: null },
  ]);
});

it("restores the date a version had before when a release that changed it is undone", async () => {
  world.versions = world.versions.map((entry) =>
    entry.id === "201" ? { ...entry, releaseDate: "2026-12-24" } : entry,
  );
  const view = await render();
  await press(view, "Release");
  await setDate(view, "2026-12-08");
  await confirm(view, "Release");
  await act(async () => {
    await world.toasts[0]?.undo?.run();
  });
  expect(sent().at(-1)).toEqual({
    sourceId,
    versionId: "201",
    released: false,
    releaseDate: "2026-12-24",
  });
});

it("answers a release that moved open items with how many moved and no Undo", async () => {
  const view = await render();
  await press(view, "Release");
  const picker = view.root.findByProps({ role: "listbox" });
  await act(async () =>
    picker.props.onValueChange(options(view).find((entry) => entry.id === "202")),
  );
  await confirm(view, "Release");
  expect(world.toasts).toHaveLength(1);
  const [toast] = world.toasts;
  expect(toast?.description).toBe("2 items moved to 1.5");
  expect(toast?.undo).toBeUndefined();
});

it("answers an unrelease with a toast whose Undo releases it again on its date", async () => {
  world.updateVersion.mockImplementation(async ({ input }: { input: { versionId: string } }) => ({
    _tag: "Success",
    value: version(input.versionId, "1.3", { releaseDate: "2026-11-01" }),
  }));
  const view = await render("1.3");
  await press(view, "Unrelease");
  await confirm(view, "Unrelease");
  const [toast] = world.toasts;
  expect(toast?.title).toBe("Unreleased 1.3");
  await act(async () => {
    await toast?.undo?.run();
  });
  expect(toast?.undo?.undone).toBe("Undone. 1.3 is released again");
  expect(sent()).toEqual([
    { sourceId, versionId: "200", released: false },
    { sourceId, versionId: "200", released: true, releaseDate: "2026-11-01" },
  ]);
});

it("reports an Undo that failed as not applied, under the line", async () => {
  const view = await render("1.3");
  await press(view, "Unrelease");
  await confirm(view, "Unrelease");
  world.updateVersion.mockResolvedValue({
    _tag: "Failure",
    cause: Cause.fail(new Error("Jira said no")),
  });
  let applied: boolean | undefined;
  await act(async () => {
    applied = await world.toasts[0]?.undo?.run();
  });
  expect(applied).toBe(false);
  expect(textOf(view.root)).toContain("Jira said no");
});

/** Every paragraph that shows a write's failure, inside a dialog or under the line. */
const shownErrors = (view: ReactTestRenderer) =>
  view.root
    .findAll((node) => node.type === "p" && textOf(node) === "Jira said no")
    .map((node) => textOf(node));

it("says inside the release dialog why a release failed, and lets it be tried again", async () => {
  world.updateVersion.mockResolvedValue({
    _tag: "Failure",
    cause: Cause.fail(new Error("Jira said no")),
  });
  const view = await render();
  await press(view, "Release");
  await confirm(view, "Release");
  const dialog = () => view.root.findByProps({ role: "alertdialog" });
  expect(textOf(dialog().findByProps({ role: "alert" }))).toBe("Jira said no");
  expect(shownErrors(view)).toEqual(["Jira said no"]);
  expect(
    dialog().find((node) => node.type === "button" && textOf(node) === "Release").props.disabled,
  ).toBe(false);

  // The line's own Release, ahead of the dialog's, opens it again.
  await act(async () =>
    view.root
      .findAll((node) => node.type === "button" && textOf(node) === "Release")[0]!
      .props.onClick(),
  );
  expect(dialog().findAllByProps({ role: "alert" })).toEqual([]);
});

it.each(["Unrelease", "Edit"] as const)(
  "says inside the %s dialog why its write failed",
  async (action) => {
    world.updateVersion.mockResolvedValue({
      _tag: "Failure",
      cause: Cause.fail(new Error("Jira said no")),
    });
    const view = await render("1.3");
    await press(view, action);
    if (action === "Unrelease") await confirm(view, "Unrelease");
    else {
      await act(async () =>
        field(view, "Name").props.onChange({
          target: { value: "1.3.1" },
        }),
      );
      await act(async () => view.root.findByType("form").props.onSubmit({ preventDefault() {} }));
    }
    const dialog = view.root.find(
      (node) => node.props.role === "alertdialog" || node.props.role === "dialog",
    );
    expect(textOf(dialog.findByProps({ role: "alert" }))).toBe("Jira said no");
    expect(shownErrors(view)).toEqual(["Jira said no"]);
  },
);

it("raises no toast for an edit", async () => {
  const view = await render();
  await press(view, "Edit");
  await act(async () =>
    field(view, "Name").props.onChange({
      target: { value: "1.4.1" },
    }),
  );
  await act(async () => view.root.findByType("form").props.onSubmit({ preventDefault() {} }));
  expect(world.toasts).toEqual([]);
});

const lineText = (view: ReactTestRenderer) => textOf(view.root.findByProps({ role: "group" }));
const removal = [{ version: "1.4", total: -1, open: -1 }];

it("lowers the total at once while a fix version removal is still writing", async () => {
  const view = await render();
  let finish!: (result: { _tag: string }) => void;
  let writing!: Promise<unknown>;
  await act(async () => {
    writing = withVersionCounts(
      environmentId,
      sourceId,
      removal,
      () => new Promise<{ _tag: string }>((resolve) => (finish = resolve)),
    );
  });
  expect(lineText(view)).toContain("3 of 4 done");
  await act(async () => {
    finish({ _tag: "Failure" });
    await writing;
  });
  expect(lineText(view)).toContain("3 of 5 done");
});

it("keeps a written change until the version is read again, then shows the read", async () => {
  const written = new Date(2026, 11, 10, 13);
  vi.setSystemTime(written);
  world.readAt = written.getTime();
  const view = await render();
  await act(async () => {
    await withVersionCounts(environmentId, sourceId, removal, async () => ({ _tag: "success" }));
  });
  expect(lineText(view)).toContain("3 of 4 done");
  world.progress = { total: 4, open: 1 };
  world.readAt = new Date(2026, 11, 10, 14).getTime();
  await act(async () =>
    view.update(
      <WorkVersionLine
        environmentId={environmentId}
        sourceId={sourceId}
        name="1.4"
        onRenamed={onRenamed}
      />,
    ),
  );
  expect(lineText(view)).toContain("3 of 4 done");
});

it("counts an item moving into done at once, and takes it back when the write fails", async () => {
  const view = await render();
  const item = { ref: { sourceId }, status: "todo", fixVersions: ["1.4"] } as never;
  let finish!: (result: { _tag: string }) => void;
  let writing!: Promise<unknown>;
  await act(async () => {
    writing = withStatusVersionCounts(
      environmentId,
      item,
      "done",
      () => new Promise<{ _tag: string }>((resolve) => (finish = resolve)),
    );
  });
  expect(lineText(view)).toContain("4 of 5 done");
  await act(async () => {
    finish({ _tag: "failed" });
    await writing;
  });
  expect(lineText(view)).toContain("3 of 5 done");
});

const renderLines = async (names: ReadonlyArray<string>) => {
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(
      <WorkVersionLines
        environmentId={environmentId}
        sourceId={sourceId}
        names={names}
        onRenamed={onRenamed}
      />,
    );
  });
  views.push(view);
  return view;
};
const groups = (view: ReactTestRenderer) =>
  view.root.findAll((node) => node.type === "div" && node.props.role === "group");

it("shows two chosen versions a line each in release-date order, each with Edit and Release", async () => {
  world.versions = [
    version("201", "1.4", { releaseDate: "2027-01-20" }),
    version("202", "1.5", { releaseDate: "2026-12-24" }),
  ];
  const view = await renderLines(["1.4", "1.5"]);
  expect(groups(view).map((node) => node.props["aria-label"])).toEqual([
    "Fix version 1.5",
    "Fix version 1.4",
  ]);
  expect(buttons(view)).toEqual(["Edit", "Release", "Edit", "Release"]);
});

it("puts an undated version after the dated ones among three", async () => {
  world.versions = [
    version("201", "1.4"),
    version("202", "1.5", { releaseDate: "2027-02-01" }),
    version("203", "1.6", { releaseDate: "2026-12-24" }),
  ];
  const view = await renderLines(["1.4", "1.5", "1.6"]);
  expect(groups(view).map((node) => node.props["aria-label"])).toEqual([
    "Fix version 1.6",
    "Fix version 1.5",
    "Fix version 1.4",
  ]);
});

it("follows a rename on one of several lines with the name it had", async () => {
  world.versions = [version("201", "1.4"), version("202", "1.5")];
  world.updateVersion.mockImplementation(async () => ({
    _tag: "Success",
    value: version("202", "1.5.1"),
  }));
  const view = await renderLines(["1.4", "1.5"]);
  const line = groups(view)[1]!;
  await act(async () =>
    line.find((node) => node.type === "button" && textOf(node) === "Edit").props.onClick(),
  );
  const dialog = view.root.findByProps({ role: "dialog" });
  await act(async () =>
    field(view, "Name").props.onChange({
      target: { value: "1.5.1" },
    }),
  );
  await act(async () => dialog.findByType("form").props.onSubmit({ preventDefault: () => {} }));
  expect(onRenamed).toHaveBeenCalledWith("1.5", "1.5.1");
});

it("sums up four chosen versions in one line with their date range and no actions", async () => {
  world.versions = [
    version("201", "1.4", { releaseDate: "2027-01-20" }),
    version("202", "1.5", { releaseDate: "2026-12-01" }),
    version("203", "1.6"),
    version("204", "1.7", { releaseDate: "2026-12-24" }),
  ];
  const view = await renderLines(["1.4", "1.5", "1.6", "1.7"]);
  const [summary, ...rest] = groups(view);
  expect(rest).toEqual([]);
  expect(textOf(summary!)).toBe("4 fix versions, 1 Dec to 20 Jan");
  expect(buttons(view)).toEqual([]);
});

it("sums up four undated versions by count alone", async () => {
  world.versions = ["1.4", "1.5", "1.6", "1.7"].map((name, index) => version(`${index}`, name));
  const view = await renderLines(["1.4", "1.5", "1.6", "1.7"]);
  expect(textOf(groups(view)[0]!)).toBe("4 fix versions");
});

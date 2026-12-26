import { cloneElement, type ReactElement, type ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  WorkItemId,
  WorkSourceId,
  type WorkItemDetail,
  type WorkVersion,
} from "@t3tools/contracts/fd/work-management";

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  // GT's testing entry renders the English source with no provider and no React.
  const sourceGT = await (await import("gt-react/testing")).getGT();
  return { ...gt, useGT: () => sourceGT };
});
vi.mock("../../components/ui/badge", () => ({
  Badge: ({ render, children }: { render?: ReactElement; children?: ReactNode }) =>
    render === undefined ? <span>{children}</span> : cloneElement(render, {}, children),
}));
vi.mock("../../components/ui/button", () => ({
  Button: (props: object) => <button {...props} />,
}));
vi.mock("../../components/ui/input", () => ({ Input: (props: object) => <input {...props} /> }));
// The real picker is a Combobox, driven in WorkVersionPicker.browser.test.tsx; here its rows are
// plain buttons and its search a plain input.
vi.mock("./WorkSearchPicker", () => ({
  WorkSearchPicker: ({
    rows,
    query,
    onQueryChange,
    onPick,
    inputLabel,
    children,
  }: {
    rows: ReadonlyArray<{ key: string; label: string; detail?: string }>;
    query: string;
    onQueryChange: (query: string) => void;
    onPick: (row: unknown) => void;
    inputLabel: string;
    children?: ReactNode;
  }) =>
    children ?? (
      <>
        <input
          aria-label={inputLabel}
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
        />
        {rows.map((row) => (
          <button key={row.key} type="button" onClick={() => onPick(row)}>
            {row.label}
            {row.detail ?? ""}
          </button>
        ))}
      </>
    ),
}));
const world = vi.hoisted(() => ({
  versions: [] as Array<WorkVersion>,
  createVersion: vi.fn(),
  toasts: [] as Array<{ title: string; undo?: { run: () => Promise<boolean> } }>,
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({ data: { versions: world.versions }, error: null }),
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => world.createVersion,
}));
vi.mock("./state", () => ({
  useWorkWritable: () => true,
  workCommands: { createVersion: {} },
  workEnvironment: { versions: () => ({}) },
}));
vi.mock("./useWorkToasts", () => ({
  useWorkToasts: () => ({
    add: (toast: (typeof world.toasts)[number]) => world.toasts.push(toast),
  }),
}));
import { useHeldVersionCounts } from "./versionCounts";
import { WorkFixVersionsRow } from "./WorkFixVersions";

const environmentId = EnvironmentId.make("environment");
const sourceId = WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4");
const item = {
  ref: { sourceId, itemId: WorkItemId.make("PROJ-7") },
  key: "PROJ-7",
  fixVersions: ["1.4"],
} as unknown as WorkItemDetail;
const version = (name: string, patch: Partial<WorkVersion> = {}): WorkVersion => ({
  id: name,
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
const button = (view: ReactTestRenderer, text: string) =>
  view.root.find((node) => node.type === "button" && textOf(node) === text);
const ariaButton = (view: ReactTestRenderer, label: string) =>
  view.root.find((node) => node.type === "button" && node.props["aria-label"] === label);

let views: Array<ReactTestRenderer> = [];
const render = async (writable = true) => {
  const update = vi.fn(async () => ({ _tag: "success" as const, value: {} }));
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(
      <WorkFixVersionsRow
        environmentId={environmentId}
        item={item}
        writable={writable}
        update={update}
      />,
    );
  });
  views.push(view);
  return { view, update };
};
const type = async (view: ReactTestRenderer, text: string) =>
  act(async () => view.root.findByType("input").props.onChange({ target: { value: text } }));

afterEach(async () => {
  await act(async () => {
    for (const view of views) view.unmount();
  });
  views = [];
  world.toasts = [];
  world.versions = [];
  vi.resetAllMocks();
});

it("removes a version by itself and adds back only that one on Undo", async () => {
  const { view, update } = await render();
  await act(async () => ariaButton(view, "Remove fix version 1.4").props.onClick());
  expect(update).toHaveBeenCalledWith({ fixVersions: { add: [], remove: ["1.4"] } });
  const [toast] = world.toasts;
  expect(toast?.title).toBe("PROJ-7: fix version 1.4 removed");
  await act(async () => {
    await toast?.undo?.run();
  });
  expect(update).toHaveBeenLastCalledWith({ fixVersions: { add: ["1.4"], remove: [] } });
});

it("offers the item's versions, then the unreleased ones it lacks, filtered as you type", async () => {
  world.versions = [
    version("1.3", { released: true }),
    version("1.4"),
    version("1.5", { releaseDate: "2027-01-15" }),
    version("2.0"),
  ];
  const { view, update } = await render();
  const offered = () =>
    view.root
      .findAll((node) => node.type === "button" && node.props["aria-label"] === undefined)
      .map((node) => textOf(node));
  // The item's own 1.4 is listed once, chosen, before the versions it can add.
  expect(offered()).toEqual(["1.4", "1.52027-01-15", "2.0"]);
  await type(view, "1.");
  expect(offered()).toEqual(["1.4", "1.52027-01-15", "Create version 1."]);
  await act(async () => button(view, "1.52027-01-15").props.onClick());
  expect(update).toHaveBeenCalledWith({ fixVersions: { add: ["1.5"], remove: [] } });
});

const busyChips = (view: ReactTestRenderer) =>
  view.root
    .findAll((node) => node.props["aria-busy"] === "true")
    .map((node) => ({
      text: textOf(node),
      dimmed: String(node.props.className).includes("opacity-60"),
    }));

const rerender = (view: ReactTestRenderer, update: unknown, fixVersions: Array<string>) =>
  act(async () =>
    view.update(
      <WorkFixVersionsRow
        environmentId={environmentId}
        item={{ ...item, fixVersions }}
        writable
        update={update as never}
      />,
    ),
  );

it("keeps an added version dimmed until the item reads it back, then shows its chip", async () => {
  world.versions = [version("1.4"), version("1.5")];
  const { view, update } = await render();
  let answer!: (value: unknown) => void;
  update.mockReturnValue(new Promise((resolve) => (answer = resolve)) as never);
  await act(async () => void button(view, "1.5").props.onClick());
  expect(update).toHaveBeenCalledWith({ fixVersions: { add: ["1.5"], remove: [] } });
  expect(busyChips(view)).toEqual([{ text: "1.5", dimmed: true }]);
  await act(async () => answer({ _tag: "success", value: {} }));
  // The write answered but the item has not been read again: the version must not vanish.
  expect(busyChips(view)).toEqual([{ text: "1.5", dimmed: true }]);
  await rerender(view, update, ["1.4", "1.5"]);
  expect(busyChips(view)).toEqual([]);
  expect(ariaButton(view, "Remove fix version 1.5")).toBeDefined();
  // Removed later, it does not come back dimmed.
  await rerender(view, update, ["1.4"]);
  expect(busyChips(view)).toEqual([]);
});

it("drops the dimmed chip of a version whose write fails", async () => {
  world.versions = [version("1.4"), version("1.5")];
  const { view, update } = await render();
  let answer!: (value: unknown) => void;
  update.mockReturnValue(new Promise((resolve) => (answer = resolve)) as never);
  await act(async () => void button(view, "1.5").props.onClick());
  expect(busyChips(view)).toEqual([{ text: "1.5", dimmed: true }]);
  await act(async () => answer({ _tag: "failed", message: "Jira refused it." }));
  expect(busyChips(view)).toEqual([]);
});

const field = (view: ReactTestRenderer, label: string) =>
  view.root.find((node) => node.type === "input" && node.props["aria-label"] === label);
const submit = (view: ReactTestRenderer) =>
  act(async () => view.root.findByType("form").props.onSubmit({ preventDefault: () => {} }));

it("ends with Create and the typed name, which opens a form and creates nothing yet", async () => {
  world.versions = [version("1.4"), version("1.5")];
  const { view, update } = await render();
  await type(view, "1.5");
  expect(buttons(view)).not.toContain("Create version 1.5");
  await type(view, " 2.0 ");
  expect(buttons(view).at(-1)).toBe("Create version 2.0");
  await act(async () => button(view, "Create version 2.0").props.onClick());
  expect(field(view, "Version name").props.value).toBe("2.0");
  expect(field(view, "Release date").props.value).toBe("");
  expect(buttons(view)).toEqual(expect.arrayContaining(["Cancel", "Create"]));
  expect(world.createVersion).not.toHaveBeenCalled();
  expect(update).not.toHaveBeenCalled();
});

it("Create sends the checked name and date, keeps the version dimmed until it is read back", async () => {
  let resolve!: (value: unknown) => void;
  world.createVersion.mockReturnValue(new Promise((done) => (resolve = done)));
  const { view, update } = await render();
  await type(view, "2.O");
  await act(async () => button(view, "Create version 2.O").props.onClick());
  await act(async () => field(view, "Version name").props.onChange({ target: { value: "2.0" } }));
  await act(async () =>
    field(view, "Release date").props.onChange({ target: { value: "2027-02-01" } }),
  );
  await submit(view);
  expect(world.createVersion).toHaveBeenCalledWith({
    environmentId,
    input: { sourceId, name: "2.0", releaseDate: "2027-02-01" },
  });
  const pendingChip = view.root.find((node) => node.props["aria-busy"] === "true");
  expect(pendingChip.props.className).toContain("opacity-60");
  expect(textOf(pendingChip)).toBe("2.0");
  await act(async () =>
    resolve({ _tag: "Success", value: version("2.0", { releaseDate: "2027-02-01" }) }),
  );
  expect(update).toHaveBeenCalledWith({ fixVersions: { add: ["2.0"], remove: [] } });
  expect(busyChips(view)).toEqual([{ text: "2.0", dimmed: true }]);
  await rerender(view, update, ["1.4", "2.0"]);
  expect(busyChips(view)).toEqual([]);
});

it("Create without a date sends only the name", async () => {
  world.createVersion.mockResolvedValue({ _tag: "Success", value: version("2.0") });
  const { view, update } = await render();
  await type(view, "2.0");
  await act(async () => button(view, "Create version 2.0").props.onClick());
  await submit(view);
  expect(world.createVersion).toHaveBeenCalledWith({
    environmentId,
    input: { sourceId, name: "2.0" },
  });
  expect(update).toHaveBeenCalledWith({ fixVersions: { add: ["2.0"], remove: [] } });
});

it("Cancel goes back to the list and sends nothing", async () => {
  const { view, update } = await render();
  await type(view, "2.0");
  await act(async () => button(view, "Create version 2.0").props.onClick());
  await act(async () => button(view, "Cancel").props.onClick());
  expect(view.root.findAllByType("form")).toEqual([]);
  expect(buttons(view)).toContain("Create version 2.0");
  expect(world.createVersion).not.toHaveBeenCalled();
  expect(update).not.toHaveBeenCalled();
});

it("lists dated unreleased versions before undated ones, nearest date first", async () => {
  world.versions = [
    version("1.5"),
    version("2.0", { releaseDate: "2027-03-01" }),
    version("1.6", { releaseDate: "2027-01-15" }),
  ];
  const { view } = await render();
  expect(buttons(view).filter((text) => text !== "1.4")).toEqual([
    "1.62027-01-15",
    "2.02027-03-01",
    "1.5",
  ]);
});

it("shows the versions without controls where the item cannot be written", async () => {
  const { view } = await render(false);
  expect(buttons(view)).toEqual([]);
  expect(textOf(view.root)).toContain("1.4");
});

function HeldProbe({ version }: { version: string }) {
  const { total, open } = useHeldVersionCounts(environmentId, sourceId, version, 0);
  return <output>{`${total}/${open}`}</output>;
}
const held = (view: ReactTestRenderer) => textOf(view.root.findByType("output"));

it("counts a removed version's item out of it at once, and back in when the write fails", async () => {
  let finish!: (outcome: { _tag: "failed"; message: string }) => void;
  const update = vi.fn(
    () => new Promise<{ _tag: "failed"; message: string }>((resolve) => (finish = resolve)),
  );
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(
      <>
        <HeldProbe version="1.4" />
        <WorkFixVersionsRow
          environmentId={environmentId}
          item={{ ...item, status: "todo" } as WorkItemDetail}
          writable
          update={update}
        />
      </>,
    );
  });
  views.push(view);
  let removing!: Promise<unknown>;
  await act(async () => {
    removing = ariaButton(view, "Remove fix version 1.4").props.onClick();
  });
  expect(held(view)).toBe("-1/-1");
  await act(async () => {
    finish({ _tag: "failed", message: "Jira said no" });
    await removing;
  });
  expect(held(view)).toBe("0/0");
});

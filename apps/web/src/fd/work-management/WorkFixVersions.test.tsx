import { cloneElement, type ReactElement, type ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts";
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
  Button: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/input", () => ({ Input: (props: object) => <input {...props} /> }));
vi.mock("../../components/ui/popover", () => {
  const passthrough = ({ children }: { children?: unknown }) => children ?? null;
  return { Popover: passthrough, PopoverPopup: passthrough, PopoverTrigger: passthrough };
});
const world = vi.hoisted(() => ({
  versions: [] as Array<WorkVersion>,
  createVersion: vi.fn(),
  toasts: [] as Array<{ title: string; actionProps?: { onClick: () => void } }>,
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
  await act(async () => toast?.actionProps?.onClick());
  expect(update).toHaveBeenLastCalledWith({ fixVersions: { add: ["1.4"], remove: [] } });
});

it("offers the unreleased versions the item does not have, filtered as you type", async () => {
  world.versions = [
    version("1.3", { released: true }),
    version("1.4"),
    version("1.5", { releaseDate: "2027-01-15" }),
    version("2.0"),
  ];
  const { view, update } = await render();
  const offered = () => buttons(view).filter((text) => text !== "1.4");
  // The item's own 1.4 is its chip, never an offer.
  expect(buttons(view).filter((text) => text === "1.4")).toHaveLength(1);
  expect(offered()).toEqual(["1.52027-01-15", "2.0"]);
  await type(view, "1.");
  expect(offered()).toEqual(["1.52027-01-15", "Create 1."]);
  await act(async () => button(view, "1.52027-01-15").props.onClick());
  expect(update).toHaveBeenCalledWith({ fixVersions: { add: ["1.5"], remove: [] } });
});

it("ends with Create and the typed name, which creates it and adds it to the item", async () => {
  world.versions = [version("1.4"), version("1.5")];
  world.createVersion.mockResolvedValue({
    _tag: "Success",
    value: version("2.0"),
  });
  const { view, update } = await render();
  await type(view, "1.5");
  expect(buttons(view)).not.toContain("Create 1.5");
  await type(view, " 2.0 ");
  expect(buttons(view).at(-1)).toBe("Create 2.0");
  await act(async () => button(view, "Create 2.0").props.onClick());
  expect(world.createVersion).toHaveBeenCalledWith({
    environmentId,
    input: { sourceId, name: "2.0" },
  });
  expect(update).toHaveBeenCalledWith({ fixVersions: { add: ["2.0"], remove: [] } });
});

it("shows the versions without controls where the item cannot be written", async () => {
  const { view } = await render(false);
  expect(buttons(view)).toEqual([]);
  expect(textOf(view.root)).toContain("1.4");
});

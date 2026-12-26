import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type WorkItemDetail,
  WorkItemId,
  WorkSourceId,
} from "@t3tools/contracts/fd/work-management";

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  const sourceGT = await (await import("gt-react/testing")).getGT();
  return { ...gt, useGT: () => sourceGT };
});
vi.mock("../../components/ui/textarea", () => ({
  Textarea: (props: object) => <textarea {...props} />,
}));
vi.mock("../../lib/utils", () => ({
  cn: (...names: unknown[]) => names.filter(Boolean).join(" "),
}));
const query = vi.hoisted(() => vi.fn());
vi.mock("../../state/query", () => ({ useEnvironmentQuery: query }));
vi.mock("./state", () => ({
  workEnvironment: { people: (request: unknown) => ({ people: request }) },
}));
import { WorkMentionTextarea } from "./WorkMentionTextarea";

const ref = {
  sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
  itemId: WorkItemId.make("PROJ-4"),
};
const bo = { id: "acc-bo", label: "Bo Chen" };
/** Where the textarea's bottom edge sits in an 800px-tall window. */
let boxBottom = 100;
const element = {
  focus: vi.fn(),
  setSelectionRange: vi.fn(),
  getBoundingClientRect: () => ({ bottom: boxBottom }),
};

let view!: ReactTestRenderer;
const onValueChange = vi.fn();
const onMention = vi.fn();
const onKeyDown = vi.fn();

const render = async (people: boolean, value = "") => {
  const node = (text: string) => (
    <WorkMentionTextarea
      environmentId={EnvironmentId.make("env")}
      item={{ ref, capabilities: { people } as WorkItemDetail["capabilities"] }}
      value={text}
      onValueChange={onValueChange}
      onMention={onMention}
      onKeyDown={onKeyDown}
    />
  );
  await act(async () => {
    view = create(node(value), {
      createNodeMock: (each) =>
        (each.props as { role?: string }).role === "listbox"
          ? { offsetHeight: 200 }
          : each.type === "div"
            ? { querySelector: () => element }
            : {},
    });
  });
  return {
    /** The parent's next render after a pick, with the caret where the pick left it. */
    settle: async (text: string) => {
      await act(async () => view.update(node(text)));
    },
    type: async (text: string) => {
      await act(async () =>
        view.root.findByType("textarea").props.onChange({
          target: { value: text, selectionStart: text.length, selectionEnd: text.length },
        }),
      );
      await act(async () => view.update(node(text)));
    },
  };
};
const options = () => view.root.findAll((node) => node.props.role === "option");
const textOf = (node: ReactTestInstance): string =>
  node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");
const listbox = () => view.root.find((node) => node.props.role === "listbox");

beforeEach(() => {
  // The people search waits on window timers, which the node renderer lacks; here it runs at once.
  boxBottom = 100;
  vi.stubGlobal("window", {
    innerHeight: 800,
    setTimeout: (run: () => void) => {
      run();
      return 0;
    },
    clearTimeout: () => {},
  });
  query.mockImplementation((atom: unknown) =>
    atom === null ? { data: null } : { data: { people: [bo] } },
  );
});
afterEach(async () => {
  await act(async () => view.unmount());
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("offers the source's people for the @ being typed and inserts the one chosen", async () => {
  const box = await render(true);
  await box.type("Over to @bo");
  expect(query).toHaveBeenLastCalledWith({
    people: {
      environmentId: "env",
      input: { sourceId: ref.sourceId, query: "bo", itemId: ref.itemId },
    },
  });
  expect(options().map(textOf)).toEqual(["Bo Chen"]);

  await act(async () => options()[0]!.props.onClick());
  expect(onValueChange).toHaveBeenLastCalledWith("Over to @Bo Chen ");
  expect(onMention).toHaveBeenCalledWith(bo);
  expect(element.setSelectionRange).toHaveBeenCalledWith(17, 17);
});

it("chooses the highlighted person with Enter", async () => {
  const box = await render(true);
  await box.type("@b");
  const preventDefault = vi.fn();
  await act(async () =>
    view.root.findByType("textarea").props.onKeyDown({ key: "Enter", preventDefault }),
  );
  expect(preventDefault).toHaveBeenCalled();
  expect(onValueChange).toHaveBeenLastCalledWith("@Bo Chen ");
  expect(onMention).toHaveBeenCalledWith(bo);
});

it("closes the picker after a pick, with the caret at the end of the inserted name", async () => {
  const box = await render(true);
  await box.type("Over to @bo");
  await act(async () => options()[0]!.props.onClick());
  await box.settle("Over to @Bo Chen ");
  expect(element.setSelectionRange).toHaveBeenLastCalledWith(17, 17);
  expect(options()).toHaveLength(0);
  expect(view.root.findByType("textarea").props["aria-expanded"]).toBe(false);
});

it("opens the picker again for the next @ typed after a pick", async () => {
  const box = await render(true);
  await box.type("@bo");
  await act(async () => options()[0]!.props.onClick());
  await box.settle("@Bo Chen ");
  await box.type("@Bo Chen and @b");
  expect(options().map(textOf)).toEqual(["Bo Chen"]);
});

it("opens the picker for an @ typed where an earlier pick started, once that name is gone", async () => {
  const box = await render(true);
  await box.type("@bo");
  await act(async () => options()[0]!.props.onClick());
  await box.settle("@Bo Chen ");
  // The comment was sent and the box emptied for the next one.
  await box.settle("");
  await box.type("@b");
  expect(options().map(textOf)).toEqual(["Bo Chen"]);
});

it("opens the picker for a new @ typed in place of a deleted pick", async () => {
  const box = await render(true);
  await box.type("Over to @bo");
  await act(async () => options()[0]!.props.onClick());
  await box.settle("Over to @Bo Chen ");
  await box.type("Over to @");
  await box.type("Over to @b");
  expect(options().map(textOf)).toEqual(["Bo Chen"]);
});

it("keeps the picker closed while typing on after a picked name", async () => {
  const box = await render(true);
  await box.type("@bo");
  await act(async () => options()[0]!.props.onClick());
  await box.settle("@Bo Chen ");
  await box.type("@Bo Chen is");
  expect(options()).toHaveLength(0);
});

it.each([
  ["Cmd", { metaKey: true }],
  ["Ctrl", { ctrlKey: true }],
])("passes %s+Enter to the send handler while the picker is open", async (_, modifier) => {
  const box = await render(true);
  await box.type("@b");
  expect(options()).toHaveLength(1);
  const event = { key: "Enter", preventDefault: vi.fn(), ...modifier };
  await act(async () => view.root.findByType("textarea").props.onKeyDown(event));
  expect(onKeyDown).toHaveBeenCalledWith(event);
  expect(onValueChange).not.toHaveBeenCalledWith("@Bo Chen ");
  expect(onMention).not.toHaveBeenCalled();
});

it("picks with Tab while the picker is open", async () => {
  const box = await render(true);
  await box.type("@b");
  await act(async () =>
    view.root.findByType("textarea").props.onKeyDown({ key: "Tab", preventDefault: vi.fn() }),
  );
  expect(onMention).toHaveBeenCalledWith(bo);
  expect(onKeyDown).not.toHaveBeenCalled();
});

it("offers nothing and asks for no one where the source has no people", async () => {
  const box = await render(false);
  await box.type("Over to @bo");
  expect(query).not.toHaveBeenCalledWith(expect.anything());
  expect(options()).toHaveLength(0);
  expect(view.root.findAll((node) => node.props.role === "listbox")).toHaveLength(0);
});

it("offers nothing for an email address", async () => {
  const box = await render(true);
  await box.type("mail me@bo");
  expect(options()).toHaveLength(0);
});

it("lists people whose name starts with what was typed first, with their email and picture", async () => {
  const mart = { id: "acc-mart", label: "Mart Artman", detail: "mart@acme.io" };
  const arthur = {
    id: "acc-arthur",
    label: "Arthur Lee",
    detail: "arthur@acme.io",
    avatarUrl: "https://avatars.example/arthur.png",
  };
  query.mockImplementation((atom: unknown) =>
    atom === null ? { data: null } : { data: { people: [mart, arthur] } },
  );
  const box = await render(true);
  await box.type("@art");
  expect(options().map(textOf)).toEqual(["Arthur Leearthur@acme.io", "Mart Artmanmart@acme.io"]);
  const detail = options()[0]!.find((node) => node.children.includes("arthur@acme.io"));
  expect(detail.props.className).toContain("text-muted-foreground");
  expect(options()[0]!.findByType("img").props.src).toBe("https://avatars.example/arthur.png");
  expect(options()[1]!.findAllByType("img")).toHaveLength(0);

  await act(async () => options()[0]!.props.onClick());
  expect(onMention).toHaveBeenCalledWith({ id: "acc-arthur", label: "Arthur Lee" });
});

it("opens the picker below the box, in the flow, where there is room for it", async () => {
  const box = await render(true);
  await box.type("@bo");
  expect(listbox().props.className).not.toContain("absolute");
});

it("draws the picker with the Combobox popup's look, not a border of its own", async () => {
  const box = await render(true);
  await box.type("@bo");
  const className = String(listbox().props.className);
  expect(className).toContain("dropdown-glass");
  expect(className.split(" ")).not.toContain("border");
  expect(className).not.toContain("bg-popover");
});

it("opens the picker above the box where there is less room below than its height", async () => {
  boxBottom = 700;
  const box = await render(true);
  await box.type("@bo");
  expect(listbox().props.className).toContain("bottom-full");
  expect(listbox().props.className).not.toContain("top-full");
});

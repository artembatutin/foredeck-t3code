import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts";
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
const element = { focus: vi.fn(), setSelectionRange: vi.fn() };

let view!: ReactTestRenderer;
const onValueChange = vi.fn();
const onMention = vi.fn();

const render = async (people: boolean, value = "") => {
  const node = (text: string) => (
    <WorkMentionTextarea
      environmentId={EnvironmentId.make("env")}
      item={{ ref, capabilities: { people } as WorkItemDetail["capabilities"] }}
      value={text}
      onValueChange={onValueChange}
      onMention={onMention}
    />
  );
  await act(async () => {
    view = create(node(value), {
      createNodeMock: (each) => (each.type === "div" ? { querySelector: () => element } : {}),
    });
  });
  return {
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

beforeEach(() => {
  // The people search waits on window timers, which the node renderer lacks; here it runs at once.
  vi.stubGlobal("window", {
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
  expect(options().map((option) => option.props.children)).toEqual(["Bo Chen"]);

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

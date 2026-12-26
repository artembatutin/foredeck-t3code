import { cloneElement, type ReactElement, type ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import {
  type WorkComment,
  type WorkItemDetail as WorkItemDetailValue,
  WorkItemId,
  WorkSourceId,
} from "@t3tools/contracts/fd/work-management";

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  const sourceGT = await (await import("gt-react/testing")).getGT();
  const passthrough = ({ children }: { children?: unknown }) => children ?? null;
  return { ...gt, useGT: () => sourceGT, T: passthrough, Var: passthrough };
});
vi.mock("../../components/ui/button", () => ({
  Button: ({ render: _render, ...props }: { render?: unknown }) => <button {...props} />,
}));
vi.mock("../../components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children?: ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ render, children }: { render: ReactElement; children?: ReactNode }) =>
    cloneElement(render, {}, children),
  TooltipPopup: () => null,
}));
vi.mock("../../components/ui/textarea", () => ({
  Textarea: (props: object) => <textarea {...props} />,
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
vi.mock("../../lib/utils", () => ({
  cn: (...names: unknown[]) => names.filter(Boolean).join(" "),
  isMacPlatform: () => true,
  randomUUID: () => "uuid",
}));
const command = vi.hoisted(() => vi.fn());
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => command }));
vi.mock("../list-rows", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../list-rows")>()),
  FdRelativeTime: () => null,
}));
vi.mock("./shared", () => ({ SOURCE_KIND_LABELS: { jira: "Jira", markdown: "Markdown" } }));
vi.mock("./state", () => ({ useWorkWritable: () => true, workCommands: {} }));
// The picker has its own tests; here it is the textarea, with the mention it reports.
vi.mock("./WorkMentionTextarea", () => ({
  WorkMentionTextarea: ({
    environmentId: _environmentId,
    item: _item,
    onValueChange,
    ...props
  }: {
    environmentId: unknown;
    item: unknown;
    onValueChange: (value: string) => void;
  }) => (
    <textarea
      {...props}
      onChange={(event: { target: { value: string } }) => onValueChange(event.target.value)}
    />
  ),
}));
const WorkMarkdownMock = vi.hoisted(
  () =>
    function WorkMarkdown({ text }: { text: string }) {
      return <p data-markdown>{text}</p>;
    },
);
vi.mock("./WorkMarkdown", () => ({ WorkMarkdown: WorkMarkdownMock }));
import { useWorkCommentDrafts } from "./commentDraft";
import { WorkCommentsSection } from "./WorkCommentsSection";

const ref = {
  sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
  itemId: WorkItemId.make("PROJ-4"),
};

const comment = (id: string, body: string, extra: Partial<WorkComment> = {}): WorkComment => ({
  id,
  author: { id: "other", label: "Ann" },
  body,
  createdAt: "2026-12-10T10:00:00.000Z",
  updatedAt: null,
  ...extra,
});

const item = (overrides: Partial<WorkItemDetailValue> = {}) =>
  ({
    ref,
    kind: "jira",
    key: "PROJ-4",
    url: "https://acme.atlassian.net/browse/PROJ-4",
    invalid: null,
    comments: [],
    commentsTruncated: false,
    capabilities: {
      create: true,
      statuses: ["todo"],
      fields: [],
      comments: "add",
      transitions: true,
      people: true,
      commentEdits: true,
    },
    ...overrides,
  }) as WorkItemDetailValue;

/** Each rendered comment row sits 100px below the one before it, in a panel that scrolls. */
const scroller = { scrollTop: 0, scrollHeight: 5_000, clientHeight: 500, parentElement: null };
const textarea = { focus: vi.fn(), setSelectionRange: vi.fn() };
let view!: ReactTestRenderer;
const rowIds = () =>
  view.root
    .findAll((node) => node.type === "div" && node.props["data-comment-id"] !== undefined)
    .map((node) => node.props["data-comment-id"] as string);
const rows = new Map<string, object>();
/** A rendered comment row as the DOM would give it; rows hold no ref, so no node mock reaches them. */
const rowMock = (id: string) => {
  const known = rows.get(id);
  if (known !== undefined) return known;
  const row = {
    dataset: { commentId: id },
    parentElement: scroller,
    getBoundingClientRect: () => ({ top: rowIds().indexOf(id) * 100 }),
    scrollIntoView: () => {},
  };
  rows.set(id, row);
  return row;
};
const nodeMock = (element: { type: unknown }) =>
  element.type === "textarea"
    ? textarea
    : { querySelector: () => textarea, querySelectorAll: () => rowIds().map(rowMock) };

const render = async (value: WorkItemDetailValue) => {
  await act(async () => {
    view = create(<WorkCommentsSection environmentId={EnvironmentId.make("env")} item={value} />, {
      createNodeMock: nodeMock,
    });
  });
  return view;
};

const textOf = (node: ReactTestInstance): string =>
  node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");
const buttons = (root: ReactTestInstance, name: string) =>
  root.findAll(
    (node) =>
      node.type === "button" && (textOf(node) === name || node.props["aria-label"] === name),
  );
const rowOf = (id: string) =>
  view.root.find((node) => node.type === "div" && node.props["data-comment-id"] === id);
const box = () =>
  view.root.find((node) => node.type === "textarea" && node.props["aria-label"] === "New comment");

beforeEach(() => {
  command.mockReset();
  textarea.focus.mockClear();
  scroller.scrollTop = 0;
  rows.clear();
  useWorkCommentDrafts.setState({ byKey: {} });
});
afterEach(async () => {
  await act(async () => view.unmount());
});

it("folds one delivery's run of Factory comments with the shared fold, not a native details", async () => {
  const update = (n: number) =>
    `Delivery ${n}. Factory delivery 0f8e7d6c-5b4a-4392-8170-6e5d4c3b2a19, update ${n}.`;
  await render(
    item({
      comments: [
        comment("c1", update(1), { author: { id: "factory", label: "Factory" } }),
        comment("c2", update(2), { author: { id: "factory", label: "Factory" } }),
      ],
    }),
  );
  expect(view.root.findAll((node) => node.type === "details")).toEqual([]);
  const folds = view.root.findAll(
    (node) => node.type === "div" && node.props["data-fd-fold"] !== undefined,
  );
  expect(folds).toHaveLength(1);
  const toggle = folds[0]!.children[0] as ReactTestInstance;
  expect(toggle.props["aria-expanded"]).toBe(false);
  await act(async () => toggle.props.onClick());
  expect(toggle.props["aria-expanded"]).toBe(true);
  expect(rowIds()).toEqual(["c1", "c2"]);
});

it("keeps a Factory fold open, or closed, when another update joins the delivery's run", async () => {
  const factory = (n: number) =>
    comment(
      `c${n}`,
      `Delivery ${n}. Factory delivery 0f8e7d6c-5b4a-4392-8170-6e5d4c3b2a19, update ${n}.`,
      {
        author: { id: "factory", label: "Factory" },
        createdAt: `2026-12-10T10:0${n}:00.000Z`,
      },
    );
  const rerender = (count: number) =>
    act(async () =>
      view.update(
        <WorkCommentsSection
          environmentId={EnvironmentId.make("env")}
          item={item({ comments: Array.from({ length: count }, (_, i) => factory(i + 1)) })}
        />,
      ),
    );
  const toggle = () =>
    view.root.find((node) => node.type === "div" && node.props["data-fd-fold"] !== undefined)
      .children[0] as ReactTestInstance;
  await render(item({ comments: [factory(1), factory(2)] }));
  await act(async () => toggle().props.onClick());

  await rerender(3);
  expect(toggle().props["aria-expanded"]).toBe(true);
  expect(textOf(toggle())).toContain("Delivery 3.");
  expect(rowIds()).toEqual(["c1", "c2", "c3"]);

  await act(async () => toggle().props.onClick());
  await rerender(4);
  expect(toggle().props["aria-expanded"]).toBe(false);
  expect(textOf(toggle())).toContain("Delivery 4.");
});

const key = (name: string, extra: { metaKey?: boolean; ctrlKey?: boolean } = {}) => ({
  key: name,
  metaKey: false,
  ctrlKey: false,
  ...extra,
  nativeEvent: { isComposing: false },
  preventDefault: vi.fn(),
  stopPropagation: vi.fn(),
});

const replyingTo = () =>
  view.root
    .findAll((node) => node.type === "button" && textOf(node).startsWith("Replying to"))
    .map(textOf);
const answered = () =>
  view.root
    .findAll((node) => node.type === "div" && node.props["data-replying"] === true)
    .map((node) => node.props["data-comment-id"] as string);
const pressReply = (id: string) => act(async () => buttons(rowOf(id), "Reply")[0]!.props.onClick());

it("replies to one comment without touching the text, however often Reply is pressed", async () => {
  await render(item({ comments: [comment("c1", "Login fails on Safari.\nSteps below.")] }));
  await act(async () => box().props.onChange({ target: { value: "Also" } }));
  await pressReply("c1");
  await pressReply("c1");
  await pressReply("c1");
  expect(box().props.value).toBe("Also");
  expect(replyingTo()).toEqual(["Replying to Ann: Login fails on Safari."]);
  expect(answered()).toEqual(["c1"]);
  expect(textarea.focus).toHaveBeenCalled();
});

it("moves the reply to another comment, which then is the only one marked", async () => {
  await render(
    item({
      comments: [
        comment("c1", "Login fails on Safari."),
        comment("c2", "Works for me.", { author: { id: "bob", label: "Bob" } }),
      ],
    }),
  );
  await pressReply("c1");
  await pressReply("c2");
  expect(replyingTo()).toEqual(["Replying to Bob: Works for me."]);
  expect(answered()).toEqual(["c2"]);
  expect(box().props.value).toBe("");
});

it("goes to the answered comment from the Replying to line", async () => {
  await render(item({ comments: [comment("c1", "Login fails."), comment("c2", "Later.")] }));
  await pressReply("c1");
  const target = rowMock("c1") as { scrollIntoView?: unknown };
  target.scrollIntoView = vi.fn();
  await act(async () =>
    view.root
      .find((node) => node.type === "button" && textOf(node).startsWith("Replying to"))
      .props.onClick(),
  );
  expect(target.scrollIntoView).toHaveBeenCalled();
});

it("dismisses the reply with its × and keeps what was typed", async () => {
  await render(item({ comments: [comment("c1", "Login fails.")] }));
  await pressReply("c1");
  await act(async () => box().props.onChange({ target: { value: "Thanks" } }));
  await act(async () => buttons(view.root, "Cancel reply")[0]!.props.onClick());
  expect(replyingTo()).toEqual([]);
  expect(answered()).toEqual([]);
  expect(box().props.value).toBe("Thanks");
});

it("dismisses the reply with Escape only once the box is empty", async () => {
  await render(item({ comments: [comment("c1", "Login fails.")] }));
  await pressReply("c1");
  await act(async () => box().props.onChange({ target: { value: "Thanks" } }));
  const typed = key("Escape");
  await act(async () => box().props.onKeyDown(typed));
  expect(typed.preventDefault).not.toHaveBeenCalled();
  expect(replyingTo()).toHaveLength(1);

  await act(async () => box().props.onChange({ target: { value: "" } }));
  expect(replyingTo()).toHaveLength(1);
  const empty = key("Escape");
  await act(async () => box().props.onKeyDown(empty));
  expect(empty.stopPropagation).toHaveBeenCalled();
  expect(replyingTo()).toEqual([]);
});

it("sends a reply as the comment's quote, once, in front of what was typed", async () => {
  command.mockResolvedValue({ _tag: "Success", value: { commentId: "c9" } });
  await render(item({ comments: [comment("c1", "Login fails on Safari.\nSteps below.")] }));
  await pressReply("c1");
  await act(async () => box().props.onChange({ target: { value: "Fixed in 2.1." } }));
  await pressReply("c1");
  await act(async () => box().props.onKeyDown(key("Enter", { metaKey: true })));
  expect(command).toHaveBeenCalledWith({
    environmentId: "env",
    input: {
      ref,
      body: "> Ann wrote:\n> Login fails on Safari.\n> Steps below.\n\nFixed in 2.1.",
      clientRequestId: "uuid",
    },
  });
  expect(box().props.value).toBe("");
  expect(replyingTo()).toEqual([]);
});

it("keeps the reply's comment when a failed write puts the text back", async () => {
  command.mockResolvedValue({ _tag: "Failure", cause: Cause.fail(new Error("Jira is down.")) });
  await render(item({ comments: [comment("c1", "Login fails.")] }));
  await pressReply("c1");
  await act(async () => box().props.onChange({ target: { value: "Fixed." } }));
  await act(async () => box().props.onKeyDown(key("Enter", { metaKey: true })));
  expect(box().props.value).toBe("Fixed.");
  expect(replyingTo()).toEqual(["Replying to Ann: Login fails."]);
});

it("keeps the reply with the draft when the item is closed and opened again", async () => {
  const value = item({ comments: [comment("c1", "Login fails.")] });
  await render(value);
  await pressReply("c1");
  await act(async () => view.unmount());
  await render(value);
  expect(replyingTo()).toEqual(["Replying to Ann: Login fails."]);
  expect(box().props.value).toBe("");
});

const at = (day: number) => ({
  createdAt: `2026-12-${String(day).padStart(2, "0")}T10:00:00.000Z`,
});
const rerender = (value: WorkItemDetailValue) =>
  act(async () =>
    view.update(<WorkCommentsSection environmentId={EnvironmentId.make("env")} item={value} />),
  );

it("drops the reply when the comment it answers is deleted in the source of an item with older comments", async () => {
  const older = comment("c2", "Older.", at(2));
  const answered = comment("c3", "Login fails.", at(3));
  await render(item({ commentsTruncated: true, comments: [older, answered] }));
  await pressReply("c3");
  expect(replyingTo()).toEqual(["Replying to Ann: Login fails."]);
  await rerender(item({ commentsTruncated: true, comments: [older] }));
  expect(replyingTo()).toEqual([]);
});

it("keeps a reply to a comment that newer ones push past the item's latest comments", async () => {
  command.mockResolvedValue({ _tag: "Success", value: { commentId: "c9" } });
  const answered = comment("c1", "Login fails.", at(1));
  await render(item({ commentsTruncated: true, comments: [answered, comment("c2", "B.", at(2))] }));
  await pressReply("c1");
  await act(async () => view.unmount());
  await render(
    item({
      commentsTruncated: true,
      comments: [comment("c2", "B.", at(2)), comment("c3", "C.", at(3))],
    }),
  );
  expect(replyingTo()).toEqual(["Replying to Ann: Login fails."]);
  await act(async () => box().props.onChange({ target: { value: "Fixed." } }));
  await act(async () => box().props.onKeyDown(key("Enter", { metaKey: true })));
  expect(command).toHaveBeenCalledWith({
    environmentId: "env",
    input: { ref, body: "> Ann wrote:\n> Login fails.\n\nFixed.", clientRequestId: "uuid" },
  });
});

it("drops the reply when the comment it answers is deleted, here or in the source", async () => {
  command.mockResolvedValue({ _tag: "Success", value: undefined });
  const mine = comment("mine", "Mine.", { mine: true, author: { id: "me", label: "Me" } });
  await render(item({ comments: [comment("c1", "Login fails."), mine] }));
  await pressReply("mine");
  expect(replyingTo()).toEqual(["Replying to Me: Mine."]);
  await act(async () => buttons(rowOf("mine"), "Delete comment")[0]!.props.onClick());
  const dialog = view.root.find((node) => node.props.role === "alertdialog");
  await act(async () => buttons(dialog, "Delete comment")[0]!.props.onClick());
  expect(replyingTo()).toEqual([]);

  await pressReply("c1");
  expect(replyingTo()).toHaveLength(1);
  await act(async () =>
    view.update(
      <WorkCommentsSection
        environmentId={EnvironmentId.make("env")}
        item={item({ comments: [mine] })}
      />,
    ),
  );
  expect(replyingTo()).toEqual([]);
});

it("sends an edited comment's new text, and says a comment was edited", async () => {
  command.mockResolvedValue({ _tag: "Success", value: undefined });
  await render(
    item({
      comments: [
        comment("c1", "Shipped.", { author: { id: "me", label: "Me" }, mine: true }),
        comment("c2", "Earlier.", { edited: true }),
      ],
    }),
  );
  expect(textOf(rowOf("c2"))).toContain("edited");
  expect(textOf(rowOf("c1"))).not.toContain("edited");
  await act(async () => buttons(rowOf("c1"), "Edit")[0]!.props.onClick());
  const editor = view.root.find(
    (node) => node.type === "textarea" && node.props["aria-label"] === "Edit comment",
  );
  expect(editor.props.value).toBe("Shipped.");
  await act(async () => editor.props.onChange({ target: { value: "Shipped today." } }));
  await act(async () => buttons(rowOf("c1"), "Save")[0]!.props.onClick());
  expect(command).toHaveBeenCalledWith({
    environmentId: "env",
    input: { ref, commentId: "c1", body: "Shipped today." },
  });
  expect(
    view.root.findAll(
      (node) => node.type === "textarea" && node.props["aria-label"] === "Edit comment",
    ),
  ).toHaveLength(0);
});

it("posts the people still mentioned in a comment, and keeps an edited comment's mentions", async () => {
  command.mockResolvedValue({ _tag: "Success", value: { commentId: "c9" } });
  const bo = { id: "acc-bo", label: "Bo Chen" };
  const ann = { id: "acc-ann", label: "Ann" };
  await render(
    item({
      comments: [
        comment("c1", "Thanks @Bo Chen", {
          author: { id: "me", label: "Me" },
          mine: true,
          mentions: [bo],
        }),
      ],
    }),
  );
  await act(async () => box().props.onMention(bo));
  await act(async () => box().props.onMention(ann));
  await act(async () => box().props.onChange({ target: { value: "Over to @Bo Chen" } }));
  await act(async () => buttons(view.root, "Comment")[0]!.props.onClick());
  expect(command).toHaveBeenLastCalledWith({
    environmentId: "env",
    input: { ref, body: "Over to @Bo Chen", clientRequestId: "uuid", mentions: [bo] },
  });

  await act(async () => buttons(rowOf("c1"), "Edit")[0]!.props.onClick());
  const editor = view.root.find(
    (node) => node.type === "textarea" && node.props["aria-label"] === "Edit comment",
  );
  await act(async () => editor.props.onChange({ target: { value: "Thanks a lot @Bo Chen" } }));
  await act(async () => buttons(rowOf("c1"), "Save")[0]!.props.onClick());
  expect(command).toHaveBeenLastCalledWith({
    environmentId: "env",
    input: { ref, commentId: "c1", body: "Thanks a lot @Bo Chen", mentions: [bo] },
  });
});

it("offers Edit and Delete only on the account's own comment that Work did not post", async () => {
  command.mockResolvedValue({ _tag: "Success", value: undefined });
  await render(
    item({
      comments: [
        comment("theirs", "Theirs."),
        comment("posted", "Done. Foredeck thread t1, result.", { mine: true, postedByWork: true }),
        comment("mine", "Mine.", { mine: true }),
        comment("table", "A table.", { mine: true, partial: true }),
      ],
    }),
  );
  for (const id of ["theirs", "posted"]) {
    expect(buttons(rowOf(id), "Edit")).toHaveLength(0);
    expect(buttons(rowOf(id), "Delete comment")).toHaveLength(0);
    expect(buttons(rowOf(id), "Reply")).toHaveLength(1);
  }
  expect(buttons(rowOf("mine"), "Edit")).toHaveLength(1);
  expect(buttons(rowOf("table"), "Edit")).toHaveLength(0);
  expect(buttons(rowOf("table"), "Edit in Jira")).toHaveLength(1);

  await act(async () => buttons(rowOf("mine"), "Delete comment")[0]!.props.onClick());
  const dialog = view.root.find((node) => node.props.role === "alertdialog");
  expect(textOf(dialog)).toContain("This cannot be undone.");
  expect(buttons(dialog, "Delete comment")).toHaveLength(1);
  expect(textOf(dialog)).toContain("Cancel");
  expect(command).not.toHaveBeenCalled();
  await act(async () => buttons(dialog, "Delete comment")[0]!.props.onClick());
  expect(command).toHaveBeenCalledWith({
    environmentId: "env",
    input: { ref, commentId: "mine" },
  });
});

it("quotes the comment a delete asks about under its author", async () => {
  await render(
    item({
      comments: [
        comment("a", "Looks good to me.\nShip it.", {
          mine: true,
          author: { id: "me", label: "Me" },
        }),
        comment("b", `> Ann wrote:\n> Old\n${"Second thoughts ".repeat(8)}\nMore.`, {
          mine: true,
          author: { id: "me", label: "Me" },
        }),
      ],
    }),
  );
  await act(async () => buttons(rowOf("b"), "Delete comment")[0]!.props.onClick());
  const dialog = view.root.find((node) => node.props.role === "alertdialog");
  const quote = textOf(dialog.findByType("figure"));
  expect(quote).toContain("Me · ");
  expect(quote).toContain(`${"Second thoughts ".repeat(5).trimEnd()}…`);
  expect(textOf(dialog)).not.toContain("Looks good to me.");
  expect(textOf(dialog)).not.toContain("More.");
});

it("says a delete is running and lets neither button be pressed until it ends", async () => {
  let finish!: (value: unknown) => void;
  command.mockReturnValue(new Promise((resolve) => (finish = resolve)));
  await render(item({ comments: [comment("mine", "Mine.", { mine: true })] }));
  await act(async () => buttons(rowOf("mine"), "Delete comment")[0]!.props.onClick());
  const dialog = () => view.root.find((node) => node.props.role === "alertdialog");
  expect(buttons(dialog(), "Cancel")[0]!.props.disabled).toBe(false);
  await act(async () => buttons(dialog(), "Delete comment")[0]!.props.onClick());
  expect(buttons(dialog(), "Delete comment")).toHaveLength(0);
  expect(buttons(dialog(), "Deleting…")[0]!.props.disabled).toBe(true);
  expect(buttons(dialog(), "Cancel")[0]!.props.disabled).toBe(true);
  await act(async () => finish({ _tag: "Success", value: undefined }));
  expect(view.root.findAll((node) => node.props.role === "alertdialog")).toHaveLength(0);
});

it("says inside the delete dialog why a comment delete failed, and lets it be tried again", async () => {
  command.mockResolvedValue({ _tag: "Failure", cause: Cause.fail(new Error("Jira is down.")) });
  await render(item({ comments: [comment("mine", "Mine.", { mine: true })] }));
  const openDelete = () =>
    act(async () => buttons(rowOf("mine"), "Delete comment")[0]!.props.onClick());
  const dialog = () => view.root.find((node) => node.props.role === "alertdialog");
  await openDelete();
  await act(async () => buttons(dialog(), "Delete comment")[0]!.props.onClick());
  expect(command).toHaveBeenCalledTimes(1);
  expect(textOf(dialog().find((node) => node.props.role === "alert"))).toBe("Jira is down.");
  expect(view.root.findAll((node) => node.props.role === "alert")).toHaveLength(1);
  expect(buttons(dialog(), "Delete comment")[0]!.props.disabled).toBe(false);

  await openDelete();
  expect(dialog().findAll((node) => node.props.role === "alert")).toHaveLength(0);
});

it("loads the page before the oldest comment once, and keeps that comment where it was", async () => {
  let answer!: (value: unknown) => void;
  command.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  await render(
    item({
      comments: [comment("c51", "Newer."), comment("c52", "Newest.")],
      commentsTruncated: true,
      commentsCursor: "50",
    }),
  );
  expect(textOf(view.root)).not.toContain("Older comments are not shown.");
  const show = () => buttons(view.root, "Show older comments")[0]!;
  await act(async () => {
    void show().props.onClick();
    void show().props.onClick();
  });
  expect(command).toHaveBeenCalledTimes(1);
  expect(command).toHaveBeenCalledWith({ environmentId: "env", input: { ref, cursor: "50" } });
  await act(async () =>
    answer({
      _tag: "Success",
      value: { comments: [comment("c49", "Older."), comment("c50", "Old.")] },
    }),
  );
  expect(rowIds()).toEqual(["c49", "c50", "c51", "c52"]);
  // c51 moved two rows down as the page went in above it; the panel scrolled with it.
  expect(scroller.scrollTop).toBe(200);
  expect(buttons(view.root, "Show older comments")).toHaveLength(0);
});

it("keeps a loaded comment that a newer one pushes out of the item's latest comments", async () => {
  command.mockResolvedValue({
    _tag: "Success",
    value: { comments: [comment("c49", "Older."), comment("c50", "Old.")] },
  });
  const before = item({
    comments: [comment("c51", "Newer."), comment("c52", "Newest.")],
    commentsTruncated: true,
    commentsCursor: "50",
  });
  await render(before);
  await act(async () => buttons(view.root, "Show older comments")[0]!.props.onClick());
  expect(rowIds()).toEqual(["c49", "c50", "c51", "c52"]);
  // A reply is posted: the item's window of latest comments moves up by one and drops c51.
  await act(async () =>
    view.update(
      <WorkCommentsSection
        environmentId={EnvironmentId.make("env")}
        item={{ ...before, comments: [comment("c52", "Newest."), comment("c53", "Reply.")] }}
      />,
    ),
  );
  expect(rowIds()).toEqual(["c49", "c50", "c51", "c52", "c53"]);
});

it("keeps the comment box for a source that names no comment edits", async () => {
  const { commentEdits: _edits, ...capabilities } = item().capabilities;
  await render(
    item({
      capabilities,
      comments: [comment("c1", "Mine.", { mine: true })],
    }),
  );
  expect(box()).toBeDefined();
  expect(buttons(rowOf("c1"), "Edit")).toHaveLength(0);
  expect(buttons(rowOf("c1"), "Delete comment")).toHaveLength(0);
  await act(async () => box().props.onChange({ target: { value: "Hi" } }));
  expect(textOf(view.root)).toContain("Comments are added only; edit them in Jira.");
});

const sendingRows = () =>
  view.root
    .findAll((node) => node.type === "div" && node.props["aria-busy"] === "true")
    .map((node) => ({
      text: textOf(node),
      dimmed: String(node.props.className).includes("opacity-60"),
    }));
const post = async (text: string) => {
  await act(async () => box().props.onChange({ target: { value: text } }));
  await act(async () => void buttons(view.root, "Comment")[0]!.props.onClick());
};

it.each(["jira", "markdown"] as const)(
  "shows a posted %s comment dimmed as Sending… until the item reads it back",
  async (kind) => {
    let answer!: (value: unknown) => void;
    command.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const before = item({ kind, comments: [comment("c1", "First.")] });
    await render(before);
    await post("Looks good.");
    expect(box().props.value).toBe("");
    expect(sendingRows()).toEqual([{ text: "You · Sending…Looks good.", dimmed: true }]);
    await act(async () => answer({ _tag: "Success", value: { commentId: "c2" } }));
    // Still shown until the refreshed item carries it, so it never vanishes in between.
    expect(sendingRows()).toHaveLength(1);
    await act(async () =>
      view.update(
        <WorkCommentsSection
          environmentId={EnvironmentId.make("env")}
          item={{ ...before, comments: [...before.comments, comment("c2", "Looks good.")] }}
        />,
      ),
    );
    expect(sendingRows()).toEqual([]);
    expect(rowIds()).toEqual(["c1", "c2"]);
  },
);

it("puts a comment whose write fails back in the box and says why", async () => {
  let answer!: (value: unknown) => void;
  command.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  await render(item());
  await post("Looks good.");
  expect(sendingRows()).toHaveLength(1);
  await act(async () => answer({ _tag: "Failure", cause: Cause.fail(new Error("Jira is down.")) }));
  expect(sendingRows()).toEqual([]);
  expect(box().props.value).toBe("Looks good.");
  expect(textOf(view.root.findByProps({ role: "alert" }))).toBe("Jira is down.");
});

it.each(["jira", "markdown"] as const)(
  "hands a %s comment's mentions to the renderer, and none for the same text unmentioned",
  async (kind) => {
    const bo = { id: "acc-bo", label: "Bo Chen" };
    await render(
      item({
        kind,
        comments: [
          comment("c1", "Over to @Bo Chen", { mentions: [bo] }),
          comment("c2", "Over to @Bo Chen"),
        ],
      }),
    );
    const markdownOf = (id: string) => rowOf(id).find((node) => node.type === WorkMarkdownMock);
    expect(markdownOf("c1").props.mentions).toEqual([bo]);
    expect(markdownOf("c2").props.mentions).toBeUndefined();
  },
);

it("says under the box who a draft notifies, until their name leaves the text", async () => {
  const bo = { id: "acc-bo", label: "Bo Chen" };
  await render(item());
  const notifies = () =>
    view.root
      .findAll((node) => node.type === "p" && textOf(node).startsWith("Notifies:"))
      .map(textOf);
  await act(async () => box().props.onMention(bo));
  await act(async () => box().props.onChange({ target: { value: "Over to @Bo Chen " } }));
  expect(notifies()).toEqual(["Notifies: Bo Chen"]);

  await act(async () => box().props.onChange({ target: { value: "Over to " } }));
  expect(notifies()).toEqual([]);
});

/** A thread's first comment, so the comment after it, a reply in it, has a reply quoting it. */
const opener = comment("c0", "Start.", { author: { id: "cy", label: "Cy" } });
const inThread = (body: string) => `> Cy wrote:\n> Start.\n\n${body}`;

const quotedLine = () =>
  view.root.findAll((node) => node.type === "button" && node.props["aria-expanded"] !== undefined);
const markdownTexts = (id: string) =>
  rowOf(id)
    .findAll((node) => node.props["data-markdown"] === true)
    .map(textOf);

it("folds a reply's quote of a shown comment to one line that opens it and goes to the comment", async () => {
  const question = comment("c1", inThread("Login fails on Safari.\nSteps below."));
  const answer = comment(
    "c2",
    "> Ann wrote:\n> Login fails on Safari.\n> Steps below.\n\nFixed in 2.1.",
    { author: { id: "bob", label: "Bob" } },
  );
  await render(item({ comments: [opener, question, answer] }));
  const [line] = quotedLine();
  expect(line && textOf(line)).toBe("Ann: Login fails on Safari.");
  expect(line?.props["aria-expanded"]).toBe(false);
  expect(markdownTexts("c2")).toEqual(["Fixed in 2.1."]);
  const target = rowMock("c1") as { scrollIntoView?: unknown };
  target.scrollIntoView = vi.fn();
  await act(async () => line!.props.onClick());
  expect(quotedLine()[0]?.props["aria-expanded"]).toBe(true);
  expect(markdownTexts("c2")).toEqual([
    "> Login fails on Safari.\n> Steps below.",
    "Fixed in 2.1.",
  ]);
  expect(target.scrollIntoView).toHaveBeenCalled();
  expect(rowIds()).toEqual(["c0", "c1", "c2"]);
});

it("names the author of an opened quote once, in place of its folded line", async () => {
  const question = comment("c1", inThread("Agreed. The unit test covers it."));
  const answer = comment("c2", "> Ann wrote:\n> Agreed. The unit test covers it.\n\nMerged.", {
    author: { id: "bob", label: "Bob" },
  });
  await render(item({ comments: [opener, question, answer] }));
  await act(async () => quotedLine()[0]!.props.onClick());
  const row = rowOf("c2");
  const shownText = row.children.map((child) =>
    typeof child === "string" ? child : textOf(child),
  );
  const authorCount = shownText.join("\n").split("Ann").length - 1;
  expect(quotedLine().map(textOf)).toEqual(["Ann wrote:"]);
  expect(authorCount).toBe(1);
});

it("shows a quoted mention as a mention, and replying notifies only who the reply names", async () => {
  command.mockResolvedValue({ _tag: "Success", value: { commentId: "c9" } });
  const bo = { id: "acc-bo", label: "Bo Chen" };
  const cy = { id: "acc-cy", label: "Cy" };
  const question = comment("c1", inThread("Over to @Bo Chen"), { mentions: [bo] });
  const answer = comment("c2", "> Ann wrote:\n> Over to @Bo Chen\n\nOn it, @Cy", {
    author: { id: "bob", label: "Bob" },
    mentions: [cy],
  });
  await render(item({ comments: [opener, question, answer] }));
  await act(async () => quotedLine()[0]!.props.onClick());
  const quote = rowOf("c2").findAll((node) => node.type === WorkMarkdownMock)[0];
  expect(quote?.props.text).toBe("> Over to @Bo Chen");
  expect(quote?.props.mentions).toEqual([bo]);

  // Bo was picked, then dropped from the text, before Reply quoted the comment naming them.
  await act(async () => box().props.onMention(bo));
  await act(async () => box().props.onChange({ target: { value: "Thanks" } }));
  await act(async () => buttons(rowOf("c1"), "Reply")[0]!.props.onClick());
  await act(async () =>
    box().props.onChange({ target: { value: `${box().props.value as string}. Done.` } }),
  );
  await act(async () => buttons(view.root, "Comment")[0]!.props.onClick());
  expect(command).toHaveBeenLastCalledWith({
    environmentId: "env",
    input: {
      ref,
      body: "> Ann wrote:\n> Over to @Bo Chen\n\nThanks. Done.",
      clientRequestId: "uuid",
    },
  });
});

it.each(["jira", "markdown"] as const)(
  "folds a %s reply whose quote was edited, or quotes no shown comment, to its header and first line",
  async (kind) => {
    const question = comment("c1", "Over to @Bo Chen");
    const trimmed = comment("c2", "> Ann wrote:\n> Over to @Bo\n\nOn it.", {
      author: { id: "bob", label: "Bob" },
    });
    const unknown = comment("c3", "> Cy wrote:\n> Something no one here said.\n\nFixed in 2.1.");
    await render(item({ kind, comments: [question, trimmed, unknown] }));
    expect(quotedLine().map(textOf)).toEqual([
      "Ann wrote: Over to @Bo",
      "Cy wrote: Something no one here said.",
    ]);
    expect(markdownTexts("c2")).toEqual(["On it."]);
    await act(async () => quotedLine()[0]!.props.onClick());
    expect(quotedLine().map(textOf)).toEqual([
      "Ann wrote:",
      "Cy wrote: Something no one here said.",
    ]);
    expect(markdownTexts("c2")).toEqual(["> Over to @Bo", "On it."]);
  },
);

it("shows a quote without a reply's header as an ordinary quote", async () => {
  const body = "> Something no one here said.\n\nFixed in 2.1.";
  await render(item({ comments: [comment("c1", "Login fails."), comment("c2", body)] }));
  expect(quotedLine()).toEqual([]);
  expect(markdownTexts("c2")).toEqual([body]);
});

it("folds a reply's edited quote while it is sending", async () => {
  command.mockReturnValue(new Promise(() => {}));
  await render(item({ comments: [comment("c1", "Over to @Bo Chen")] }));
  await post("> Ann wrote:\n> Over to @Bo\n\nOn it.");
  expect(sendingRows()).toEqual([
    { text: "You · Sending…Ann wrote: Over to @BoOn it.", dimmed: true },
  ]);
  expect(quotedLine().map(textOf)).toEqual(["Ann wrote: Over to @Bo"]);
});

it("posts the comment with Cmd+Enter, and does nothing with an empty box", async () => {
  command.mockResolvedValue({ _tag: "Success", value: { commentId: "c9" } });
  await render(item());
  await act(async () => box().props.onKeyDown(key("Enter", { metaKey: true })));
  expect(command).not.toHaveBeenCalled();

  await act(async () => box().props.onChange({ target: { value: "Looks good" } }));
  expect(textOf(view.root)).toContain("⌘ Enter to send");
  await act(async () => box().props.onKeyDown(key("Enter")));
  expect(command).not.toHaveBeenCalled();
  await act(async () => box().props.onKeyDown(key("Enter", { metaKey: true })));
  expect(command).toHaveBeenCalledWith({
    environmentId: "env",
    input: { ref, body: "Looks good", clientRequestId: "uuid" },
  });
  expect(box().props.value).toBe("");
  expect(textOf(view.root)).not.toContain("to send");
});

it("saves an edit with Cmd+Enter, and Escape leaves the edit with the comment's text", async () => {
  command.mockResolvedValue({ _tag: "Success", value: undefined });
  const mine = { author: { id: "me", label: "Me" }, mine: true };
  await render(item({ comments: [comment("c1", "Shipped.", mine)] }));
  const editor = () =>
    view.root.find(
      (node) => node.type === "textarea" && node.props["aria-label"] === "Edit comment",
    );
  await act(async () => buttons(rowOf("c1"), "Edit")[0]!.props.onClick());
  await act(async () => editor().props.onChange({ target: { value: "Shipped today." } }));
  const escape = key("Escape");
  await act(async () => editor().props.onKeyDown(escape));
  expect(escape.preventDefault).toHaveBeenCalled();
  expect(view.root.findAll((node) => node.props["aria-label"] === "Edit comment")).toHaveLength(0);
  expect(textOf(rowOf("c1"))).toContain("Shipped.");
  expect(command).not.toHaveBeenCalled();

  await act(async () => buttons(rowOf("c1"), "Edit")[0]!.props.onClick());
  expect(editor().props.value).toBe("Shipped.");
  await act(async () => editor().props.onChange({ target: { value: "Shipped today." } }));
  await act(async () => editor().props.onKeyDown(key("Enter", { metaKey: true })));
  expect(command).toHaveBeenCalledWith({
    environmentId: "env",
    input: { ref, commentId: "c1", body: "Shipped today." },
  });
});

it("keeps an unsent comment per item when the item is closed and opened again", async () => {
  command.mockResolvedValue({ _tag: "Success", value: { commentId: "c9" } });
  await render(item());
  await act(async () => box().props.onChange({ target: { value: "Half a thou" } }));
  await act(async () => view.unmount());

  const other = { ...ref, itemId: WorkItemId.make("PROJ-5") };
  await render(item({ ref: other }));
  expect(box().props.value).toBe("");
  await act(async () => view.unmount());

  await render(item());
  expect(box().props.value).toBe("Half a thou");
  await act(async () => box().props.onKeyDown(key("Enter", { metaKey: true })));
  expect(command).toHaveBeenCalledTimes(1);
  await act(async () => view.unmount());

  await render(item());
  expect(box().props.value).toBe("");
});

it("forgets an unsent comment once its box is cleared", async () => {
  await render(item());
  await act(async () => box().props.onChange({ target: { value: "Never mind" } }));
  await act(async () => view.unmount());
  await render(item());
  expect(box().props.value).toBe("Never mind");
  await act(async () => box().props.onChange({ target: { value: "" } }));
  await act(async () => view.unmount());
  await render(item());
  expect(box().props.value).toBe("");
});

it("sets a reply in under the comment it answers, and leaves a comment of its own apart", async () => {
  const bob = { id: "bob", label: "Bob" };
  await render(
    item({
      comments: [
        comment("c1", "Need info first."),
        comment("c2", "Unrelated.", { author: bob }),
        comment("c3", "@Ann Who did you ask?", { author: bob }),
        comment("c4", "> Bob wrote:\n> @Ann Who did you ask?\n\nThe other team."),
        comment("c5", "Done."),
      ],
    }),
  );
  const replies = view.root.findAll((node) => node.type === "div" && node.props.role === "group");
  expect(replies.map((node) => node.props["aria-label"])).toEqual(["Replies to Ann"]);
  expect(
    replies[0]!
      .findAll((node) => node.props["data-comment-id"] !== undefined)
      .map((node) => node.props["data-comment-id"]),
  ).toEqual(["c3", "c4"]);
  expect(rowIds()).toEqual(["c1", "c3", "c4", "c2", "c5"]);
});

const threadOf = (id: string) =>
  view.root
    .findAll((node) => node.type === "div" && node.props.role === "group")
    .find((group) => group.findAll((node) => node.props["data-comment-id"] === id).length > 0);

it("sets a reply in under the comment it quotes with no quote line, and a reply to it keeps its line", async () => {
  const bob = { id: "bob", label: "Bob" };
  await render(
    item({
      comments: [
        comment("c1", "Login fails."),
        comment("c2", "Apart.", { author: bob }),
        comment("c3", "> Ann wrote:\n> Login fails.\n\nWhich browser?", { author: bob }),
        comment("c4", "> Bob wrote:\n> Which browser?\n\nSafari."),
      ],
    }),
  );
  expect(threadOf("c3")?.props["aria-label"]).toBe("Replies to Ann");
  expect(threadOf("c4")).toBe(threadOf("c3"));
  expect(rowIds()).toEqual(["c1", "c3", "c4", "c2"]);
  expect(rowOf("c3").findAll((node) => node.props["aria-expanded"] !== undefined)).toEqual([]);
  expect(markdownTexts("c3")).toEqual(["Which browser?"]);
  expect(quotedLine().map(textOf)).toEqual(["Bob: Which browser?"]);
  expect(markdownTexts("c4")).toEqual(["Safari."]);
});

it("pins the comment box to the panel's bottom edge, one line high, and Reply focuses it in place", async () => {
  await render(item({ comments: [comment("c1", "Login fails.")] }));
  const pinned = view.root.find((node) => node.type === "div" && node.props["data-pinned"]);
  expect(pinned.props.className).toContain("sticky bottom-0");
  expect(pinned.findAll((node) => node === box())).toHaveLength(1);
  expect(box().props.rows).toBe(1);
  await pressReply("c1");
  expect(textarea.focus).toHaveBeenCalledWith({ preventScroll: true });
});

it("moves a reply under the comment it quotes once an older page loads it, keeping the reply in place", async () => {
  command.mockResolvedValue({
    _tag: "Success",
    value: { comments: [comment("c49", "Older."), comment("c50", "Login fails.")] },
  });
  await render(
    item({
      comments: [
        comment("c51", "> Ann wrote:\n> Login fails.\n\nWhich browser?", {
          author: { id: "bob", label: "Bob" },
        }),
        comment("c52", "Newest."),
      ],
      commentsTruncated: true,
      commentsCursor: "50",
    }),
  );
  expect(threadOf("c51")).toBeUndefined();
  expect(quotedLine().map(textOf)).toEqual(["Ann wrote: Login fails."]);
  await act(async () => buttons(view.root, "Show older comments")[0]!.props.onClick());
  expect(rowIds()).toEqual(["c49", "c50", "c51", "c52"]);
  expect(threadOf("c51")?.props["aria-label"]).toBe("Replies to Ann");
  expect(quotedLine()).toEqual([]);
  expect(scroller.scrollTop).toBe(200);
});

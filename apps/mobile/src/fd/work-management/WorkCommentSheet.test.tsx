/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const world = vi.hoisted(() => ({
  goBack: vi.fn(),
  setOlder: vi.fn(),
  commands: {} as Record<string, ReturnType<typeof vi.fn>>,
}));
vi.mock("@effect/atom-react", () => ({ useAtom: () => [null, world.setOlder] }));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({ goBack: world.goBack }) }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <p>{children}</p>,
  AppTextInput: ({
    accessibilityLabel,
    value,
    onChangeText,
  }: {
    accessibilityLabel: string;
    value: string;
    onChangeText: (text: string) => void;
  }) => (
    <textarea
      aria-label={accessibilityLabel}
      value={value}
      onChange={(event) => onChangeText(event.target.value)}
    />
  ),
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button aria-label={label} onClick={onPress} />
  ),
}));
vi.mock("../../components/ui/ErrorBanner", () => ({ ErrorBanner: () => null }));
vi.mock("../../lib/uuid", () => ({ uuidv4: () => "request-1" }));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: string) => (world.commands[command] ??= vi.fn()),
}));
vi.mock("./shared", () => ({
  Field: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  workCommandError: () => "failed",
  WorkSheet: ({
    title,
    footer,
    children,
  }: {
    title: string;
    footer?: ReactNode;
    children?: ReactNode;
  }) => (
    <section aria-label={title}>
      {children}
      {footer}
    </section>
  ),
}));
vi.mock("./state", () => ({
  useWorkItem: () => ({ item: { capabilities: { commentEdits: true } } }),
  workCommands: { comment: "comment", editComment: "editComment" },
  workOlderCommentsAtom: () => "older-comments",
  workOlderCommentsKey: () => "key",
}));

import { WorkCommentSheet, type WorkCommentParams } from "./WorkCommentSheet";

const params = {
  environmentId: EnvironmentId.make("env-a"),
  projectId: ProjectId.make("project-a"),
  sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
  itemId: WorkItemId.make("10001"),
};
const ref = { sourceId: params.sourceId, itemId: params.itemId };

let root: Root;
let container: HTMLElement;

const render = (extra: Partial<WorkCommentParams>) =>
  act(() =>
    root.render(
      <WorkCommentSheet
        {...({ route: { params: { ...params, ...extra } } } as Parameters<
          typeof WorkCommentSheet
        >[0])}
      />,
    ),
  );
const box = () => container.querySelector<HTMLTextAreaElement>("textarea[aria-label='Comment']");

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  world.commands = {
    comment: vi.fn().mockResolvedValue({ _tag: "Success", value: undefined }),
    editComment: vi.fn().mockResolvedValue({ _tag: "Success", value: undefined }),
  };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("the comment sheet", () => {
  it("names the comment a reply answers, and sends its quote once in front of the text", async () => {
    const quote = "> Ann wrote:\n> Can we ship this today?\n\n";
    render({ reply: { quote, author: "Ann", preview: "Can we ship this today?" } });

    expect(container.querySelector("section")?.getAttribute("aria-label")).toBe("Reply");
    expect(container.querySelector("p")?.textContent).toBe(
      "Replying to Ann: Can we ship this today?",
    );
    expect(box()?.value).toBe("");
    const input = container.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
        input,
        "Yes.",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      container.querySelector<HTMLButtonElement>("button[aria-label='Post comment']")!.click(),
    );
    expect(world.commands.comment).toHaveBeenCalledWith({
      environmentId: params.environmentId,
      input: { ref, body: `${quote}Yes.`, clientRequestId: "request-1" },
    });
    expect(world.goBack).toHaveBeenCalled();
  });

  it("edits one's own comment, keeping the people it still mentions", async () => {
    render({
      edit: { commentId: "c1", body: "Thanks @Bo", mentions: [{ id: "bo", label: "Bo" }] },
    });

    expect(container.querySelector("section")?.getAttribute("aria-label")).toBe("Edit comment");
    expect(box()?.value).toBe("Thanks @Bo");
    await act(async () =>
      container.querySelector<HTMLButtonElement>("button[aria-label='Save']")!.click(),
    );
    expect(world.commands.editComment).toHaveBeenCalledWith({
      environmentId: params.environmentId,
      input: {
        ref,
        commentId: "c1",
        body: "Thanks @Bo",
        mentions: [{ id: "bo", label: "Bo" }],
      },
    });
    expect(world.commands.comment).not.toHaveBeenCalled();
    expect(world.setOlder).toHaveBeenCalled();
  });
});

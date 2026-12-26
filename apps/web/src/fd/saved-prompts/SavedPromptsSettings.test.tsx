import type { ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

type Prompt = { id: string; name: string; prompt: string };

const mocks = vi.hoisted(() => ({
  settings: null as unknown as { savedPrompts: Prompt[] },
  otherCheckout: null as { savedPrompts: Prompt[] } | null,
  update: vi.fn(),
  toastAdd: vi.fn((_toast: unknown) => "toast-1"),
  writable: true,
}));

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  const sourceGT = await (await import("gt-react/testing")).getGT();
  const passthrough = ({ children }: { children?: unknown }) => children ?? null;
  return { ...gt, useGT: () => sourceGT, useMessages: () => gt.mFallback, T: passthrough };
});
vi.mock("~/components/ui/button", () => ({
  Button: (props: object) => <button {...props} />,
}));
vi.mock("~/components/ui/input", () => ({
  Input: (props: object) => <input {...props} />,
}));
vi.mock("~/components/ui/toast", () => ({
  toastManager: { add: mocks.toastAdd, close: vi.fn() },
}));
vi.mock("~/components/ui/textarea", () => ({
  Textarea: (props: object) => <textarea {...props} />,
}));
vi.mock("~/components/settings/settingsLayout", () => ({
  SettingsSection: ({ children }: { children?: ReactNode }) => <section>{children}</section>,
  SettingsRow: ({ control, children }: { control?: ReactNode; children?: ReactNode }) => (
    <div>
      {control}
      {children}
    </div>
  ),
}));
vi.mock("~/components/settings/SettingsScopeContext", () => {
  const scope = {
    scope: { kind: "project", label: "App", members: [{ isScratch: false }] },
    target: { environmentId: "env-1", projectId: "project-1" },
    get targets() {
      return [mocks.settings, ...(mocks.otherCheckout ? [mocks.otherCheckout] : [])].map(
        (settings) => ({ settings }),
      );
    },
  };
  return { useOptionalSettingsScope: () => scope, useSettingsScope: () => scope };
});
vi.mock("~/components/settings/useScopedSettings", () => ({
  useScopedSettings: (select?: (settings: unknown) => unknown) =>
    select === undefined ? mocks.settings : select(mocks.settings),
  useScopedSettingsWriteAllowed: () => mocks.writable,
  useUpdateScopedSettings: () => mocks.update,
}));

import { SavedPromptsSettings } from "./SavedPromptsSettings";

const REVIEW = { id: "a", name: "Review branch", prompt: "Review this branch.\nThen\nsay\nmore." };
const FIX = { id: "b", name: "Fix checks", prompt: "Fix them." };

const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
const button = (view: ReactTestRenderer, text: string) => {
  const found = view.root
    .findAll((node) => node.type === "button")
    .find((node) => textOf(node) === text || node.props["aria-label"] === text);
  if (found === undefined) throw new Error(`No button "${text}"`);
  return found;
};
const field = (view: ReactTestRenderer, label: string) =>
  view.root.find((node) => typeof node.type === "string" && node.props["aria-label"] === label);
const fields = (view: ReactTestRenderer, label: string) =>
  view.root.findAll((node) => typeof node.type === "string" && node.props["aria-label"] === label);

let view: ReactTestRenderer | null = null;
const render = async () => {
  await act(async () => {
    view = create(<SavedPromptsSettings />);
  });
  return view!;
};

beforeEach(() => {
  mocks.settings = { savedPrompts: [REVIEW, FIX] };
  mocks.otherCheckout = null;
  mocks.update.mockReset();
  mocks.toastAdd.mockClear();
  mocks.writable = true;
});
afterEach(async () => {
  if (view !== null) await act(async () => view!.unmount());
  view = null;
});

it("edits a prompt in place, keeping its id and position", async () => {
  const section = await render();
  await openForm(section);
  await act(async () =>
    field(section, "Saved prompt name").props.onChange({ target: { value: "Draft" } }),
  );
  await act(async () => button(section, "Edit Review branch").props.onClick());

  expect(field(section, "Name of Review branch").props.value).toBe("Review branch");
  expect(field(section, "Text of Review branch").props.value).toBe(REVIEW.prompt);
  expect(fields(section, "Name of Fix checks")).toHaveLength(0);

  await act(async () =>
    field(section, "Text of Review branch").props.onChange({ target: { value: "Review it." } }),
  );
  await act(async () => button(section, "Save").props.onClick());

  expect(mocks.update).toHaveBeenCalledOnce();
  expect(mocks.update).toHaveBeenCalledWith(
    { savedPrompts: [{ id: "a", name: "Review branch", prompt: "Review it." }, FIX] },
    expect.anything(),
  );
  expect(fields(section, "Name of Review branch")).toHaveLength(0);
  // The add form keeps what was typed in it.
  expect(field(section, "Saved prompt name").props.value).toBe("Draft");
});

type Failed = { onFailed: () => void };
const failWrite = async (call = 0) => {
  const options = mocks.update.mock.calls[call]![1] as Failed;
  await act(async () => options.onFailed());
};
const openForm = (section: ReactTestRenderer) =>
  act(async () => button(section, "Add prompt").props.onClick());
const typeDraft = async (section: ReactTestRenderer, name: string, prompt: string) => {
  await openForm(section);
  await act(async () =>
    field(section, "Saved prompt name").props.onChange({ target: { value: name } }),
  );
  await act(async () =>
    field(section, "Saved prompt text").props.onChange({ target: { value: prompt } }),
  );
};

it("closes the add form on a save, empty when it opens again", async () => {
  const section = await render();
  await typeDraft(section, "Ship", "Ship it.");
  await act(async () => button(section, "Save prompt").props.onClick());

  expect(mocks.update).toHaveBeenCalledExactlyOnceWith(
    { savedPrompts: [REVIEW, FIX, expect.objectContaining({ name: "Ship", prompt: "Ship it." })] },
    expect.anything(),
  );
  expect(fields(section, "Saved prompt name")).toEqual([]);
  await openForm(section);
  expect(field(section, "Saved prompt name").props.value).toBe("");
  expect(field(section, "Saved prompt text").props.value).toBe("");
});

it("puts what was typed back in the add form when the write fails", async () => {
  const section = await render();
  await typeDraft(section, "Ship", "Ship it.");
  await act(async () => button(section, "Save prompt").props.onClick());
  await failWrite();

  expect(field(section, "Saved prompt name").props.value).toBe("Ship");
  expect(field(section, "Saved prompt text").props.value).toBe("Ship it.");
});

it("keeps a newer draft when an earlier add fails", async () => {
  const section = await render();
  await typeDraft(section, "Ship", "Ship it.");
  await act(async () => button(section, "Save prompt").props.onClick());
  await openForm(section);
  await act(async () =>
    field(section, "Saved prompt text").props.onChange({ target: { value: "Newer" } }),
  );
  await failWrite();

  expect(field(section, "Saved prompt name").props.value).toBe("");
  expect(field(section, "Saved prompt text").props.value).toBe("Newer");
});

const saveReviewEdit = async (section: ReactTestRenderer) => {
  await act(async () => button(section, "Edit Review branch").props.onClick());
  await act(async () =>
    field(section, "Name of Review branch").props.onChange({ target: { value: "Review it" } }),
  );
  await act(async () =>
    field(section, "Text of Review branch").props.onChange({ target: { value: "Review it." } }),
  );
  await act(async () => button(section, "Save").props.onClick());
  expect(fields(section, "Text of Review branch")).toHaveLength(0);
};

it("opens the edit row again with the edited text when the write fails", async () => {
  const section = await render();
  await saveReviewEdit(section);
  await failWrite();

  expect(field(section, "Name of Review branch").props.value).toBe("Review it");
  expect(field(section, "Text of Review branch").props.value).toBe("Review it.");
});

it("leaves another row's edit open when an earlier edit fails", async () => {
  const section = await render();
  await saveReviewEdit(section);
  await act(async () => button(section, "Edit Fix checks").props.onClick());
  await failWrite();

  expect(fields(section, "Text of Review branch")).toHaveLength(0);
  expect(field(section, "Text of Fix checks").props.value).toBe(FIX.prompt);
});

const escape = (isComposing: boolean) => ({
  key: "Escape",
  nativeEvent: { isComposing },
  preventDefault: () => {},
});

it("puts the row back unchanged on Cancel or Escape, writing nothing", async () => {
  const section = await render();
  await act(async () => button(section, "Edit Review branch").props.onClick());
  await act(async () =>
    field(section, "Text of Review branch").props.onChange({ target: { value: "Changed" } }),
  );
  await act(async () => button(section, "Cancel").props.onClick());
  expect(fields(section, "Text of Review branch")).toHaveLength(0);

  await act(async () => button(section, "Edit Review branch").props.onClick());
  expect(field(section, "Text of Review branch").props.value).toBe(REVIEW.prompt);
  await act(async () => field(section, "Name of Review branch").props.onKeyDown(escape(false)));
  expect(fields(section, "Name of Review branch")).toHaveLength(0);
  expect(mocks.update).not.toHaveBeenCalled();
});

it("keeps the edit open on an Escape that closes an input method's candidates", async () => {
  const section = await render();
  await act(async () => button(section, "Edit Review branch").props.onClick());
  await act(async () =>
    field(section, "Name of Review branch").props.onChange({ target: { value: "Renamed" } }),
  );
  await act(async () =>
    field(section, "Text of Review branch").props.onChange({ target: { value: "Changed" } }),
  );

  for (const label of ["Name of Review branch", "Text of Review branch"]) {
    await act(async () => field(section, label).props.onKeyDown(escape(true)));
  }
  expect(field(section, "Name of Review branch").props.value).toBe("Renamed");
  expect(field(section, "Text of Review branch").props.value).toBe("Changed");

  await act(async () => field(section, "Text of Review branch").props.onKeyDown(escape(false)));
  expect(fields(section, "Text of Review branch")).toHaveLength(0);
  await act(async () => button(section, "Edit Review branch").props.onClick());
  expect(field(section, "Name of Review branch").props.value).toBe(REVIEW.name);
  expect(field(section, "Text of Review branch").props.value).toBe(REVIEW.prompt);
  expect(mocks.update).not.toHaveBeenCalled();
});

it("refuses another prompt's name beside the row and writes nothing", async () => {
  const section = await render();
  await act(async () => button(section, "Edit Review branch").props.onClick());
  await act(async () =>
    field(section, "Name of Review branch").props.onChange({ target: { value: "fix checks" } }),
  );
  await act(async () => button(section, "Save").props.onClick());

  expect(mocks.update).not.toHaveBeenCalled();
  const statuses = section.root.findAll((node) => node.props.role === "status").map(textOf);
  expect(statuses).toEqual(["Another saved prompt already has this name."]);
});

it("shows the add refusal through the message catalog", async () => {
  const section = await render();
  await openForm(section);
  await act(async () => button(section, "Save prompt").props.onClick());
  expect(textOf(section.root.find((node) => node.props.role === "status"))).toBe(
    "Give the prompt a name of at most 80 characters.",
  );
});

it("clears the add refusal once the name changes", async () => {
  const section = await render();
  await openForm(section);
  await act(async () => button(section, "Save prompt").props.onClick());
  const status = () => textOf(section.root.find((node) => node.props.role === "status"));
  expect(status()).toBe("Give the prompt a name of at most 80 characters.");

  await act(async () =>
    field(section, "Saved prompt name").props.onChange({ target: { value: "Ship it" } }),
  );
  expect(status()).toBe("");
});

it("clears a row's refusal once its name changes", async () => {
  const section = await render();
  await act(async () => button(section, "Edit Review branch").props.onClick());
  await act(async () =>
    field(section, "Name of Review branch").props.onChange({ target: { value: "fix checks" } }),
  );
  await act(async () => button(section, "Save").props.onClick());
  const statuses = () => section.root.findAll((node) => node.props.role === "status").map(textOf);
  expect(statuses()).toEqual(["Another saved prompt already has this name."]);

  await act(async () =>
    field(section, "Name of Review branch").props.onChange({ target: { value: "fix checks 2" } }),
  );
  expect(statuses()).toEqual([""]);
});

it("cannot edit without the settings grant", async () => {
  mocks.writable = false;
  const section = await render();
  expect(button(section, "Edit Review branch").props.disabled).toBe(true);
  expect(button(section, "Remove Review branch").props.disabled).toBe(true);
});

it("cannot edit when the checkouts keep different lists", async () => {
  mocks.otherCheckout = { savedPrompts: [FIX] };
  const section = await render();
  expect(button(section, "Edit Review branch").props.disabled).toBe(true);
});

type UndoToast = { title: string; actionProps: { children: string; onClick: () => void } };
const removeFirst = async () => {
  const section = await render();
  await act(async () => button(section, "Remove Review branch").props.onClick());
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith({ savedPrompts: [FIX] });
  expect(mocks.toastAdd).toHaveBeenCalledOnce();
  const toast = mocks.toastAdd.mock.calls[0]![0] as UndoToast;
  expect(toast.title).toContain("Review branch");
  expect(toast.actionProps.children).toBe("Undo");
  return { section, undo: toast.actionProps.onClick };
};
const rerender = async (section: ReactTestRenderer) => {
  await act(async () => section.update(<SavedPromptsSettings />));
};

it("offers Undo that puts a removed prompt back where it was", async () => {
  const { section, undo } = await removeFirst();
  mocks.settings = { savedPrompts: [FIX] };
  await rerender(section);

  await act(async () => undo());
  expect(mocks.update).toHaveBeenCalledTimes(2);
  expect(mocks.update).toHaveBeenLastCalledWith({ savedPrompts: [REVIEW, FIX] });
});

it("writes nothing on Undo when another prompt took the removed one's name", async () => {
  const { section, undo } = await removeFirst();
  mocks.settings = { savedPrompts: [FIX, { id: "c", name: "review BRANCH", prompt: "Other." }] };
  await rerender(section);

  await act(async () => undo());
  expect(mocks.update).toHaveBeenCalledOnce();
});

import { cloneElement, type ReactElement, type ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import {
  WorkItemId,
  WorkSourceId,
  type WorkTimeTracking,
} from "@t3tools/contracts/fd/work-management";

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  const sourceGT = await (await import("gt-react/testing")).getGT();
  const passthrough = ({ children }: { children?: unknown }) => children ?? null;
  return { ...gt, useGT: () => sourceGT, T: passthrough, Var: passthrough };
});
vi.mock("../../components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children?: ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ render, children }: { render: ReactElement; children?: ReactNode }) =>
    cloneElement(render, {}, children),
  TooltipPopup: () => null,
}));
vi.mock("../../components/ui/button", () => ({
  Button: ({ render: _render, ...props }: { render?: unknown }) => <button {...props} />,
}));
vi.mock("../../components/ui/input", () => ({
  Input: (props: object) => <input {...props} />,
}));
vi.mock("../../components/ui/spinner", () => ({ Spinner: () => <span data-spinner /> }));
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
const mocks = vi.hoisted(() => ({ setEstimate: vi.fn(), other: vi.fn(), toast: vi.fn() }));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: string) =>
    command === "setEstimate" ? mocks.setEstimate : mocks.other,
}));
vi.mock("../list-rows", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../list-rows")>()),
  FdRelativeTime: () => null,
}));
vi.mock("./state", () => ({
  useWorkWritable: () => true,
  workCommands: { setEstimate: "setEstimate" },
}));
vi.mock("./useWorkToasts", () => ({ useWorkToasts: () => ({ add: mocks.toast }) }));
vi.mock("./WorkPanelSection", () => ({
  WorkPanelSection: ({ actions, children }: { actions?: ReactNode; children?: ReactNode }) => (
    <section>
      {actions}
      {children}
    </section>
  ),
}));
import { WorkTimeSection } from "./WorkTimeSection";

const environmentId = EnvironmentId.make("env");
const ref = {
  sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
  itemId: WorkItemId.make("PROJ-4"),
};
const time = {
  originalEstimate: "1d",
  originalEstimateSeconds: 28_800,
  timeSpent: "4h",
  timeSpentSeconds: 14_400,
  remaining: "4h",
  remainingSeconds: 14_400,
  logs: [],
  logsTruncated: false,
} as unknown as WorkTimeTracking;

let view!: ReactTestRenderer;
const render = async (tracking: WorkTimeTracking = time) => {
  await act(async () => {
    view = create(
      <WorkTimeSection
        environmentId={environmentId}
        itemKey="PROJ-4"
        itemRef={ref}
        time={tracking}
      />,
    );
  });
};
/** An item whose time is all logged, as Jira reports it. */
const fullyLogged = {
  ...time,
  timeSpent: "1d",
  timeSpentSeconds: 28_800,
  remaining: "0m",
  remainingSeconds: 0,
} as WorkTimeTracking;
const textOf = (node: ReactTestInstance): string =>
  node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");
const button = (name: string) =>
  view.root.find(
    (node) =>
      node.type === "button" && (textOf(node) === name || node.props["aria-label"] === name),
  );
const input = (label: string) =>
  view.root.find((node) => node.type === "input" && node.props["aria-label"] === label);
const type = (label: string, value: string) =>
  act(async () => input(label).props.onChange({ target: { value } }));
const lastToast = () =>
  mocks.toast.mock.calls.at(-1)![0] as {
    title: string;
    undo: { label: string; run: () => Promise<boolean> };
  };

beforeEach(() => {
  mocks.setEstimate.mockReset();
  mocks.setEstimate.mockResolvedValue({ _tag: "Success", value: undefined });
  mocks.toast.mockReset();
  mocks.other.mockReset();
});
afterEach(async () => {
  await act(async () => view.unmount());
});

const meter = () => view.root.findAll((node) => node.props.role === "meter");

it("draws no bar for an item without an original estimate", async () => {
  await render({ ...time, originalEstimate: null, originalEstimateSeconds: null });
  expect(meter()).toHaveLength(0);
});

it("fills the bar with logged time over the original estimate, whatever is left", async () => {
  await render({ ...time, timeSpentSeconds: 7_200, remainingSeconds: 7_200 } as WorkTimeTracking);
  expect(meter()[0]!.props["aria-valuenow"]).toBe(25);
  const fill = meter()[0]!.children[0] as ReactTestInstance;
  expect(fill.props.className).toContain("bg-primary");
});

it("turns the bar to the warning colour once logged time passes the estimate", async () => {
  await render({ ...time, timeSpentSeconds: 36_000, remainingSeconds: 0 } as WorkTimeTracking);
  expect(meter()[0]!.props["aria-valuenow"]).toBe(100);
  const fill = meter()[0]!.children[0] as ReactTestInstance;
  expect(fill.props.className).toContain("bg-warning");
  expect(fill.props.className).not.toContain("bg-primary");
});

it("keeps the estimate editor's Save, Clear and Cancel together on one row", async () => {
  await render();
  await act(async () => button("Change estimate").props.onClick());
  let row = button("Cancel").parent!;
  while (row.type !== "div") row = row.parent!;
  expect(row.findAll((node) => node.type === "button").map(textOf)).toEqual([
    "Save",
    "Clear",
    "Cancel",
  ]);
  expect(row.props.className).toContain("shrink-0");
  expect(row.props.className).not.toContain("flex-wrap");
});

it("fills the editor with the original and remaining estimates", async () => {
  await render();
  await act(async () => button("Change estimate").props.onClick());
  expect(input("Original estimate").props.value).toBe("1d");
  expect(input("Remaining estimate").props.value).toBe("4h");
});

it("raises a toast on a saved estimate whose Undo sends the earlier estimate and remaining", async () => {
  await render();
  await act(async () => button("Change estimate").props.onClick());
  await type("Original estimate", "2d");
  await act(async () => button("Save").props.onClick());
  expect(mocks.setEstimate).toHaveBeenCalledWith({
    environmentId,
    input: { ref, estimate: "2d" },
  });
  const toast = lastToast();
  expect(toast.title).toBe("Estimate saved on PROJ-4");
  expect(toast.undo.label).toBe("Undo");
  await act(async () => {
    await toast.undo.run();
  });
  expect(mocks.setEstimate).toHaveBeenLastCalledWith({
    environmentId,
    input: { ref, estimate: "1d", remaining: "4h" },
  });
});

it("raises a toast on a cleared estimate whose Undo restores it", async () => {
  await render();
  await act(async () => button("Change estimate").props.onClick());
  await act(async () => button("Clear").props.onClick());
  expect(mocks.setEstimate).toHaveBeenCalledWith({
    environmentId,
    input: { ref, estimate: null },
  });
  const toast = lastToast();
  expect(toast.title).toBe("Estimate cleared on PROJ-4");
  await act(async () => {
    await toast.undo.run();
  });
  expect(mocks.setEstimate).toHaveBeenLastCalledWith({
    environmentId,
    input: { ref, estimate: "1d", remaining: "4h" },
  });
});

it("sends a changed remaining estimate with the original", async () => {
  await render();
  await act(async () => button("Change estimate").props.onClick());
  await type("Remaining estimate", " 2h ");
  await act(async () => button("Save").props.onClick());
  expect(mocks.setEstimate).toHaveBeenCalledWith({
    environmentId,
    input: { ref, estimate: "1d", remaining: "2h" },
  });
});

it("refuses a remaining estimate not in Jira's form without writing", async () => {
  await render();
  await act(async () => button("Change estimate").props.onClick());
  await type("Remaining estimate", "2 hours");
  await act(async () => button("Save").props.onClick());
  expect(mocks.setEstimate).not.toHaveBeenCalled();
  expect(mocks.toast).not.toHaveBeenCalled();
  expect(textOf(view.root.find((node) => node.props.role === "alert"))).toContain(
    'The remaining estimate "2 hours"',
  );
});

it("re-plans a fully logged item and undoes back to no time remaining", async () => {
  await render(fullyLogged);
  await act(async () => button("Change estimate").props.onClick());
  expect(input("Remaining estimate").props.value).toBe("0m");
  await type("Original estimate", "2d");
  await type("Remaining estimate", "1d");
  await act(async () => button("Save").props.onClick());
  expect(mocks.setEstimate).toHaveBeenCalledWith({
    environmentId,
    input: { ref, estimate: "2d", remaining: "1d" },
  });
  await act(async () => {
    await lastToast().undo.run();
  });
  expect(mocks.setEstimate).toHaveBeenLastCalledWith({
    environmentId,
    input: { ref, estimate: "1d", remaining: "0m" },
  });
});

it("sets the remaining estimate to zero", async () => {
  await render();
  await act(async () => button("Change estimate").props.onClick());
  await type("Remaining estimate", "0m");
  await act(async () => button("Save").props.onClick());
  expect(mocks.setEstimate).toHaveBeenCalledWith({
    environmentId,
    input: { ref, estimate: "1d", remaining: "0m" },
  });
  expect(view.root.findAll((node) => node.props.role === "alert")).toHaveLength(0);
});

it("raises no toast when the write fails", async () => {
  mocks.setEstimate.mockResolvedValue({
    _tag: "Failure",
    cause: Cause.fail({ _tag: "WorkUnavailable", detail: "Jira is down." }),
  });
  await render();
  await act(async () => button("Change estimate").props.onClick());
  await act(async () => button("Save").props.onClick());
  expect(mocks.setEstimate).toHaveBeenCalled();
  expect(mocks.toast).not.toHaveBeenCalled();
  expect(input("Original estimate").props.value).toBe("1d");
});

/** A write the test finishes. */
const held = () => {
  let finish!: (result: unknown) => void;
  const promise = new Promise((resolve) => {
    finish = resolve;
  });
  return { promise, finish: (result: unknown) => act(async () => finish(result)) };
};
const quick = (amount: string) =>
  view.root.find(
    (node) => node.type === "button" && node.props["aria-label"] === `Log ${amount} for today`,
  );
const spinnersIn = (node: ReactTestInstance) =>
  node.findAll((child) => child.type === "span" && child.props["data-spinner"] === true);

it("shows a spinner on a pressed quick amount until its log returns, with every amount disabled", async () => {
  const write = held();
  mocks.other.mockReset();
  mocks.other.mockReturnValue(write.promise);
  await render();
  await act(async () => {
    void quick("15m").props.onClick();
  });

  expect(spinnersIn(quick("15m"))).toHaveLength(1);
  expect(quick("15m").props["aria-busy"]).toBe(true);
  expect(spinnersIn(quick("30m"))).toHaveLength(0);
  for (const amount of ["15m", "30m", "1h", "2h"]) expect(quick(amount).props.disabled).toBe(true);

  await write.finish({ _tag: "Success", value: { logId: "1" } });
  expect(spinnersIn(quick("15m"))).toHaveLength(0);
  expect(quick("15m").props.disabled).toBe(false);
  expect(mocks.other).toHaveBeenCalledTimes(1);
});

it("says Saving… on the estimate's Save until the write returns, then closes the editor", async () => {
  const write = held();
  mocks.setEstimate.mockReturnValue(write.promise);
  await render();
  await act(async () => button("Change estimate").props.onClick());
  await type("Original estimate", "2d");
  await act(async () => {
    void button("Save").props.onClick();
  });

  expect(button("Saving…").props.disabled).toBe(true);
  expect(button("Clear").props.disabled).toBe(true);

  await write.finish({ _tag: "Success", value: undefined });
  expect(
    view.root.findAll((node) => node.type === "button" && textOf(node) === "Saving…"),
  ).toHaveLength(0);
  expect(view.root.findAll((node) => node.type === "input")).toHaveLength(0);
});

it("puts Save back on the estimate when the write fails", async () => {
  const write = held();
  mocks.setEstimate.mockReturnValue(write.promise);
  await render();
  await act(async () => button("Change estimate").props.onClick());
  await act(async () => {
    void button("Save").props.onClick();
  });
  expect(button("Saving…").props.disabled).toBe(true);

  await write.finish({
    _tag: "Failure",
    cause: Cause.fail({ _tag: "WorkUnavailable", detail: "Jira is down." }),
  });
  expect(button("Save").props.disabled).toBe(false);
});

/** An item with one work log of the signed-in account's, which it may edit. */
const withMyLog = {
  ...time,
  logs: [
    {
      id: "log-1",
      author: null,
      timeSpent: "1h",
      seconds: 3_600,
      startedAt: "2026-12-10T09:00:00.000Z",
      note: "Fixed the parser",
      mine: true,
    },
  ],
} as unknown as WorkTimeTracking;
const openLogs = () =>
  act(async () =>
    view.root
      .find((node) => node.type === "button" && textOf(node).startsWith("Show work logs"))
      .props.onClick(),
  );
const openLogEdit = async () => {
  await render(withMyLog);
  await openLogs();
  const pencil = view.root.find(
    (node) => node.type === "button" && node.props["aria-label"] === "Edit 1h work log",
  );
  await act(async () => pencil.props.onClick());
};
const editForm = () =>
  view.root.findAll((node) => node.type === "li" && node.props.onKeyDown !== undefined);

it("says inside the delete dialog why a work log delete failed, and lets it be tried again", async () => {
  mocks.other.mockResolvedValue({ _tag: "Failure", cause: Cause.fail(new Error("Jira is down.")) });
  await render(withMyLog);
  await openLogs();
  const openDelete = () =>
    act(async () =>
      view.root
        .find((node) => node.type === "button" && node.props["aria-label"] === "Delete 1h work log")
        .props.onClick(),
    );
  await openDelete();
  const dialog = () => view.root.find((node) => node.props.role === "alertdialog");
  const confirm = () =>
    dialog().find((node) => node.type === "button" && textOf(node) === "Delete work log");
  await act(async () => confirm().props.onClick());
  expect(mocks.other).toHaveBeenCalledTimes(1);
  expect(textOf(dialog().find((node) => node.props.role === "alert"))).toBe("Jira is down.");
  expect(view.root.findAll((node) => node.props.role === "alert")).toHaveLength(1);
  expect(confirm().props.disabled).toBe(false);

  await openDelete();
  expect(dialog().findAll((node) => node.props.role === "alert")).toHaveLength(0);
});

it("says a work log delete is running and lets neither button be pressed until it ends", async () => {
  let finish!: (value: unknown) => void;
  mocks.other.mockReturnValue(new Promise((resolve) => (finish = resolve)));
  await render(withMyLog);
  await openLogs();
  await act(async () =>
    view.root
      .find((node) => node.type === "button" && node.props["aria-label"] === "Delete 1h work log")
      .props.onClick(),
  );
  const dialog = () => view.root.find((node) => node.props.role === "alertdialog");
  const named = (name: string) =>
    dialog().find(
      (node) =>
        node.type === "button" && (textOf(node) === name || node.props["aria-label"] === name),
    );
  expect(named("Cancel").props.disabled).toBe(false);
  await act(async () => named("Delete work log").props.onClick());
  expect(named("Deleting…").props.disabled).toBe(true);
  expect(named("Cancel").props.disabled).toBe(true);
  await act(async () => finish({ _tag: "Success", value: undefined }));
  expect(view.root.findAll((node) => node.props.role === "alertdialog")).toHaveLength(0);
});

it("keeps an untouched work log edit's Save disabled until the amount changes", async () => {
  await openLogEdit();
  expect(button("Save").props.disabled).toBe(true);

  await type("Time spent", "2h");
  expect(button("Save").props.disabled).toBe(false);

  await type("Time spent", " 1h ");
  expect(button("Save").props.disabled).toBe(true);
});

it("enables a work log edit's Save on a changed note or day", async () => {
  await openLogEdit();
  const note = view.root.find((node) => node.type === "textarea");
  await act(async () => note.props.onChange({ target: { value: "Fixed the lexer" } }));
  expect(button("Save").props.disabled).toBe(false);
  await act(async () => note.props.onChange({ target: { value: "Fixed the parser" } }));
  expect(button("Save").props.disabled).toBe(true);

  await type("Day worked", "2026-12-01");
  expect(button("Save").props.disabled).toBe(false);
});

it("closes the work log edit on Escape without writing", async () => {
  await openLogEdit();
  const [form] = editForm();
  const event = { key: "Escape", preventDefault: vi.fn(), stopPropagation: vi.fn() };
  await act(async () => form!.props.onKeyDown(event));

  expect(editForm()).toHaveLength(0);
  expect(event.stopPropagation).toHaveBeenCalled();
  expect(mocks.other).not.toHaveBeenCalled();
});

it("closes the work log edit on Cancel without writing", async () => {
  await openLogEdit();
  await act(async () => button("Cancel").props.onClick());

  expect(view.root.findAll((node) => node.type === "textarea")).toHaveLength(0);
  expect(mocks.other).not.toHaveBeenCalled();
});

describe("Escape in the time section's edit boxes", () => {
  const focused: Array<unknown> = [];
  const renderWithFocus = async () => {
    focused.length = 0;
    await act(async () => {
      view = create(
        <WorkTimeSection
          environmentId={environmentId}
          itemKey="PROJ-4"
          itemRef={ref}
          time={time}
        />,
        {
          createNodeMock: (element) =>
            element.type === "button" ? { focus: () => focused.push(element.props) } : null,
        },
      );
    });
  };
  /** A keydown as React hands it; a consumed one reads `defaultPrevented`, which keeps the panel open. */
  const escapeKey = () => {
    const event = {
      key: "Escape",
      nativeEvent: { isComposing: false },
      defaultPrevented: false,
      preventDefault: () => {
        event.defaultPrevented = true;
      },
      stopPropagation: vi.fn(),
    };
    return event;
  };
  const noteBox = () =>
    view.root.findAll(
      (node) => node.type === "textarea" && node.props["aria-label"] === "Work log note",
    );
  /** Bubbles a keydown from `node` through every key handler above it, as the DOM would. */
  const pressIn = (node: ReactTestInstance, event: ReturnType<typeof escapeKey>) => {
    for (let current: ReactTestInstance | null = node; current !== null; current = current.parent) {
      if (typeof current.props.onKeyDown === "function") current.props.onKeyDown(event);
      if (event.stopPropagation.mock.calls.length > 0) return;
    }
  };

  it("closes the log time form without writing and keeps its note for the next Log time", async () => {
    await renderWithFocus();
    await act(async () => button("Log time").props.onClick());
    await act(async () => noteBox()[0]!.props.onChange({ target: { value: "Paired on it" } }));
    const event = escapeKey();
    await act(async () => pressIn(noteBox()[0]!, event));
    expect(event.defaultPrevented).toBe(true);
    expect(noteBox()).toHaveLength(0);
    expect(mocks.other).not.toHaveBeenCalled();
    expect(focused).toEqual([button("Log time").props]);
    await act(async () => button("Log time").props.onClick());
    expect(noteBox()[0]!.props.value).toBe("Paired on it");
  });

  it("closes the estimate editor without writing, focusing Change estimate", async () => {
    await renderWithFocus();
    await act(async () => button("Change estimate").props.onClick());
    await type("Remaining estimate", "2h");
    const event = escapeKey();
    await act(async () => pressIn(input("Remaining estimate"), event));
    expect(event.defaultPrevented).toBe(true);
    expect(
      view.root.findAll(
        (node) => node.type === "input" && node.props["aria-label"] === "Remaining estimate",
      ),
    ).toHaveLength(0);
    expect(mocks.setEstimate).not.toHaveBeenCalled();
    expect(focused).toEqual([button("Change estimate").props]);
  });
});

it("leaves out what is left when nothing is, and says it when something is", async () => {
  await render({ ...time, remaining: "0m", remainingSeconds: 0 });
  expect(textOf(view.root)).not.toContain("left");
  await render({ ...time, remaining: "1h", remainingSeconds: 3_600 });
  expect(textOf(view.root)).toContain("1h left");
});

describe("time per person", () => {
  const log = (index: number, author: { id: string; label: string }, mine: boolean) => ({
    id: `log-${index}`,
    author,
    timeSpent: "15m",
    seconds: 900,
    startedAt: new Date(Date.UTC(2026, 11, 1) + index * 3_600_000).toISOString(),
    note: "Morning stand up",
    mine,
  });
  const ann = { id: "a", label: "Ann" };
  const bob = { id: "b", label: "Bob" };
  const me = { id: "m", label: "Me" };
  /** Thirty stand-up logs from three people, of which the latest twenty are listed. */
  const standUps = {
    ...time,
    timeSpent: "7h 30m",
    timeSpentSeconds: 27_000,
    logs: Array.from({ length: 20 }, (_, index) =>
      log(29 - index, [ann, bob, me][index % 3]!, index % 3 === 2),
    ),
    logsTruncated: true,
    people: [
      { person: ann, seconds: 10_800, logs: 12, mine: false },
      { person: me, seconds: 9_000, logs: 10, mine: true },
      { person: bob, seconds: 7_200, logs: 8, mine: false },
    ],
  } as unknown as WorkTimeTracking;
  const personRows = () =>
    view.root
      .findAll((node) => node.type === "ul" && node.props["aria-label"] === "Time per person")
      .flatMap((list) => list.findAll((node) => node.type === "li"))
      .map(textOf);
  const logRows = () =>
    view.root.findAll((node) => node.type === "ul" && node.props["aria-label"] === "Work logs");
  const logsControl = () =>
    view.root.find((node) => node.type === "button" && node.props["aria-expanded"] !== undefined);

  it("opens on one row per person, most time first, and no work log", async () => {
    await render(standUps);
    expect(personRows()).toEqual(["Ann3h12 logs", "Me2h 30m10 logs", "Bob2h8 logs"]);
    expect(logRows()).toHaveLength(0);
    expect(textOf(logsControl())).toBe("Show work logs (30)");
    expect(logsControl().props["aria-expanded"]).toBe(false);
    expect(
      view.root.findAll((node) => textOf(node) === "Older work logs are not shown."),
    ).toHaveLength(0);
  });

  it("opens the work logs with their edit and delete, and closes them with the same control", async () => {
    await render(standUps);
    await act(async () => logsControl().props.onClick());
    expect(logsControl().props["aria-expanded"]).toBe(true);
    expect(logRows()[0]!.findAll((node) => node.type === "li")).toHaveLength(20);
    expect(
      view.root.findAll(
        (node) => node.type === "button" && node.props["aria-label"] === "Edit 15m work log",
      ),
    ).not.toHaveLength(0);
    expect(
      view.root.findAll(
        (node) => node.type === "p" && textOf(node) === "Older work logs are not shown.",
      ),
    ).toHaveLength(1);

    await act(async () => logsControl().props.onClick());
    expect(logRows()).toHaveLength(0);
    expect(textOf(logsControl())).toBe("Show work logs (30)");
  });

  it("raises the owner's row by a log just added, open or closed, and lowers it on its undo", async () => {
    mocks.other
      .mockResolvedValueOnce({ _tag: "Success", value: { logId: "new-1" } })
      .mockResolvedValueOnce({ _tag: "Success", value: { logId: "new-2" } });
    await render(standUps);
    await act(async () => quick("15m").props.onClick());
    expect(personRows()).toEqual(["Ann3h12 logs", "Me2h 45m11 logs", "Bob2h8 logs"]);
    expect(textOf(logsControl())).toBe("Show work logs (31)");

    await act(async () => logsControl().props.onClick());
    await act(async () => quick("30m").props.onClick());
    expect(personRows()[0]).toBe("Me3h 15m12 logs");

    mocks.other.mockResolvedValue({ _tag: "Success", value: undefined });
    await act(async () => {
      await lastToast().undo.run();
    });
    expect(personRows()).toEqual(["Ann3h12 logs", "Me2h 45m11 logs", "Bob2h8 logs"]);
  });

  it("drops what it added once a new read of the item arrives", async () => {
    mocks.other.mockResolvedValue({ _tag: "Success", value: { logId: "new-1" } });
    await render(standUps);
    await act(async () => quick("15m").props.onClick());
    await act(async () =>
      view.update(
        <WorkTimeSection
          environmentId={environmentId}
          itemKey="PROJ-4"
          itemRef={ref}
          time={{ ...standUps } as WorkTimeTracking}
        />,
      ),
    );
    expect(personRows()[1]).toBe("Me2h 30m10 logs");
  });

  it("says the totals count only the latest logs when the tracker holds more", async () => {
    await render({ ...standUps, peopleLatest: 1000 } as WorkTimeTracking);
    expect(
      view.root.findAll(
        (node) =>
          node.type === "p" && textOf(node) === "These totals count the latest 1000 work logs.",
      ),
    ).toHaveLength(1);
    expect(textOf(logsControl())).toBe("Show work logs (30+)");
  });

  it("shows an older server's time as the summary and the closed list control only", async () => {
    const { people: _people, ...older } = standUps;
    await render(older as WorkTimeTracking);
    expect(personRows()).toEqual([]);
    expect(logRows()).toHaveLength(0);
    expect(textOf(logsControl())).toBe("Show work logs (20+)");
    expect(textOf(view.root)).toBe(
      "+15m+30m+1h+2hLog time7h 30m logged of 8h, 4h leftShow work logs (20+)",
    );
    await act(async () => logsControl().props.onClick());
    expect(logRows()).toHaveLength(1);
  });

  it("edits the estimate with the work logs open", async () => {
    await render(standUps);
    await act(async () => logsControl().props.onClick());
    await act(async () => button("Change estimate").props.onClick());
    await type("Original estimate", "2d");
    await act(async () => button("Save").props.onClick());
    expect(mocks.setEstimate).toHaveBeenCalledWith({
      environmentId,
      input: { ref, estimate: "2d" },
    });
  });
});

/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { workLocalDay, workTimeStartedAt } from "@t3tools/client-runtime/fd/work-management";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type WorkItemDetail,
  WorkItemId,
  WorkSourceId,
  type WorkTimeLog,
} from "@t3tools/contracts/fd/work-management";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const world = vi.hoisted(() => ({
  alert: vi.fn(),
  writable: true,
  commands: {} as Record<string, ReturnType<typeof vi.fn>>,
}));
const { Button } = vi.hoisted(() => ({
  Button: ({
    children,
    accessibilityLabel,
    label,
    disabled,
    onPress,
  }: {
    children?: ReactNode;
    accessibilityLabel?: string;
    label?: string;
    disabled?: boolean;
    onPress?: () => void;
  }) => (
    <button aria-label={accessibilityLabel ?? label} disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("react-native", () => ({
  Alert: { alert: world.alert },
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Pressable: Button,
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  AppTextInput: ({
    accessibilityLabel,
    value,
    onChangeText,
  }: {
    accessibilityLabel: string;
    value: string;
    onChangeText: (value: string) => void;
  }) => (
    <input
      aria-label={accessibilityLabel}
      value={value}
      onChange={(event) => onChangeText(event.currentTarget.value)}
    />
  ),
}));
vi.mock("../../components/ui/Button", () => ({ Button }));
vi.mock("../../components/ui/ErrorBanner", () => ({
  ErrorBanner: ({ message }: { message: string }) => <p role="alert">{message}</p>,
}));
vi.mock("../../components/ui/ListRowLayout", () => ({
  ListRowLayout: ({
    label,
    description,
    detail,
  }: {
    label: string;
    description?: string;
    detail?: string;
  }) => (
    <div role="row" aria-label={label}>
      {[detail, description].filter(Boolean).join(" · ")}
    </div>
  ),
}));
vi.mock("../../components/ui/ListSection", () => ({
  ListSection: ({
    title,
    footer,
    children,
  }: {
    title?: string;
    footer?: string;
    children?: ReactNode;
  }) => (
    <section aria-label={title}>
      {children}
      {footer === undefined ? null : <p>{footer}</p>}
    </section>
  ),
}));
vi.mock("@t3tools/client-runtime/relative-time", () => ({
  formatRelativeTimeLabel: () => "1m ago",
}));
vi.mock("../../lib/uuid", () => ({ uuidv4: () => "request-1" }));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: string) => (world.commands[command] ??= vi.fn()),
}));
vi.mock("./shared", () => ({
  Field: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  MenuRow: ({
    label,
    actions,
    onSelect,
  }: {
    label: string;
    actions: ReadonlyArray<{ id: string; title: string }>;
    onSelect: (id: string) => void;
  }) => (
    <select aria-label={label} onChange={(event) => onSelect(event.currentTarget.value)}>
      {actions.map((action) => (
        <option key={action.id} value={action.id}>
          {action.title}
        </option>
      ))}
    </select>
  ),
  Rows: ({ children }: { children?: ReactNode }) => <>{children}</>,
  WorkSheet: ({ footer, children }: { footer?: ReactNode; children?: ReactNode }) => (
    <div>
      {children}
      <footer>{footer}</footer>
    </div>
  ),
}));
vi.mock("./state", () => ({
  useWorkWritable: () => world.writable,
  workCommands: { logTime: "logTime", deleteTimeLog: "deleteTimeLog" },
}));

import { WorkTimeSheet } from "./WorkTimeSheet";

const environmentId = EnvironmentId.make("env-a");
const ref = {
  sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
  itemId: WorkItemId.make("10001"),
};
const log = (overrides: Partial<WorkTimeLog> = {}): WorkTimeLog => ({
  id: "log-1",
  author: { id: "me", label: "Me" },
  timeSpent: "1h",
  seconds: 3_600,
  startedAt: "2026-12-10T10:00:00.000Z",
  note: "",
  mine: true,
  ...overrides,
});
const item = (logs: ReadonlyArray<WorkTimeLog> = [], remaining: string | null = null) =>
  ({
    ref,
    key: "PROJ-1",
    invalid: null,
    time: {
      originalEstimate: null,
      originalEstimateSeconds: null,
      timeSpent: "1h",
      timeSpentSeconds: 3_600,
      remaining,
      remainingSeconds: remaining === null ? null : 14_400,
      logs,
      logsTruncated: false,
    },
  }) as unknown as WorkItemDetail;

let root: Root;
let container: HTMLElement;

const render = (value: WorkItemDetail) =>
  act(() => root.render(<WorkTimeSheet environmentId={environmentId} item={value} />));
const byLabel = (label: string) => container.querySelector<HTMLElement>(`[aria-label="${label}"]`);
const type = (label: string, value: string) =>
  act(() => {
    const input = byLabel(label) as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const choose = (label: string, value: string) =>
  act(() => {
    const select = byLabel(label) as HTMLSelectElement;
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
const press = (label: string) =>
  act(async () => {
    byLabel(label)!.click();
  });
const logsControl = () =>
  container.querySelector<HTMLElement>(
    '[aria-label^="Show work logs"], [aria-label^="Hide work logs"]',
  );
const openLogs = () =>
  act(async () => {
    logsControl()!.click();
  });

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 10, 15, 30));
  world.writable = true;
  world.commands = {
    logTime: vi.fn().mockResolvedValue({ _tag: "Success", value: { logId: "log-9" } }),
    deleteTimeLog: vi.fn().mockResolvedValue({ _tag: "Success", value: undefined }),
  };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe("the Time sheet", () => {
  it("logs time on the day chosen with the command web sends", async () => {
    render(item());
    const yesterday = workLocalDay(new Date(2026, 11, 9));
    await type("Time spent", " 1h 30m ");
    choose("Day worked", yesterday);
    await type("Work log note", "Reviewed the plan");
    await press("Log time");

    expect(world.commands.logTime).toHaveBeenCalledWith({
      environmentId,
      input: {
        ref,
        duration: "1h 30m",
        startedAt: workTimeStartedAt(yesterday, new Date(2026, 11, 10, 15, 30)),
        note: "Reviewed the plan",
        clientRequestId: "request-1",
      },
    });
    expect(container.textContent).toContain("1h 30m logged on PROJ-1");
  });

  it("sends no note when none is written, and refuses a duration not in the form", async () => {
    render(item());
    await type("Time spent", "an hour");
    await press("Log time");
    expect(world.commands.logTime).not.toHaveBeenCalled();
    expect(container.querySelector("[role='alert']")?.textContent).toContain('"an hour"');

    await type("Time spent", "45m");
    await press("Log time");
    expect(world.commands.logTime!.mock.calls[0]?.[0].input).not.toHaveProperty("note");
  });

  it("undoes a log by deleting it, leaving no remaining estimate where there was none", async () => {
    render(item());
    await type("Time spent", "2h");
    await press("Log time");
    await press("Undo");

    expect(world.commands.deleteTimeLog).toHaveBeenCalledWith({
      environmentId,
      input: { ref, logId: "log-9", restoreRemaining: null },
    });
    expect(container.textContent).not.toContain("logged on PROJ-1");
    expect(container.textContent).toContain("1h logged");
    expect(container.textContent).not.toContain("left");
  });

  it("undoes a log by restoring the remaining estimate from before it", async () => {
    render(item([], "4h"));
    await type("Time spent", "15m");
    await press("Log time");
    // The source's answer to the log reaches the sheet before the undo.
    render(item([log({ id: "log-9", timeSpent: "15m" })], "3h 45m"));
    await press("Undo");

    expect(world.commands.deleteTimeLog).toHaveBeenCalledWith({
      environmentId,
      input: { ref, logId: "log-9", restoreRemaining: "4h" },
    });
  });

  it("deletes one's own log after a confirmation, and no one else's", async () => {
    render(item([log(), log({ id: "log-2", timeSpent: "3h", mine: false })]));
    await openLogs();

    expect(byLabel("Delete 3h work log")).toBeNull();
    await press("Delete 1h work log");
    expect(world.commands.deleteTimeLog).not.toHaveBeenCalled();
    const [title, , buttons] = world.alert.mock.calls[0] as [
      string,
      string,
      Array<{ text: string; onPress?: () => void }>,
    ];
    expect(title).toBe("Delete the 1h work log?");
    await act(async () => buttons.find((button) => button.text === "Delete work log")!.onPress!());
    expect(world.commands.deleteTimeLog).toHaveBeenCalledWith({
      environmentId,
      input: { ref, logId: "log-1" },
    });
  });

  it("reads its totals and logs as minutes under an hour, then hours and minutes", async () => {
    render({
      ...item(),
      time: {
        originalEstimate: "1.5h",
        originalEstimateSeconds: 5_400,
        timeSpent: "0.25h",
        timeSpentSeconds: 900,
        remaining: "0.75h",
        remainingSeconds: 2_700,
        logs: [log({ timeSpent: "0.25h", seconds: 900 })],
        logsTruncated: false,
      },
    } as WorkItemDetail);
    await openLogs();

    expect(container.textContent).toContain("15m logged of 1h 30m, 45m left");
    expect(container.textContent).not.toContain("0.25h");
    expect(byLabel("15m · Me · 1m ago")).not.toBeNull();
    expect(byLabel("Delete 15m work log")).not.toBeNull();
  });

  it("only lists the logs without Work write access", async () => {
    world.writable = false;
    render(item([log()]));
    await openLogs();

    expect(byLabel("Time spent")).toBeNull();
    expect(byLabel("Log time")).toBeNull();
    expect(byLabel("Delete 1h work log")).toBeNull();
    expect(byLabel("1h · Me · 1m ago")).not.toBeNull();
  });
});

describe("the Time sheet's time per person", () => {
  const ann = { id: "a", label: "Ann" };
  const bob = { id: "b", label: "Bob" };
  const me = { id: "me", label: "Me" };
  const standUps = (extra: object = {}) => {
    const base = item(
      Array.from({ length: 20 }, (_, index) =>
        log({
          id: `log-${index}`,
          author: [ann, bob, me][index % 3]!,
          timeSpent: "15m",
          seconds: 900,
          mine: index % 3 === 2,
        }),
      ),
    );
    return {
      ...base,
      time: {
        ...base.time!,
        logsTruncated: true,
        people: [
          { person: ann, seconds: 10_800, logs: 12, mine: false },
          { person: me, seconds: 9_000, logs: 10, mine: true },
          { person: bob, seconds: 7_200, logs: 8, mine: false },
        ],
        ...extra,
      },
    } as WorkItemDetail;
  };
  const personRows = () =>
    [...container.querySelectorAll('[aria-label="Time per person"] [role="row"]')].map(
      (row) => `${row.getAttribute("aria-label")}: ${row.textContent}`,
    );
  const logRows = () => container.querySelectorAll('[aria-label="Work logs"] [role="row"]');

  it("shows one row per person first and keeps the logs closed", () => {
    render(standUps());
    expect(personRows()).toEqual(["Ann: 3h · 12 logs", "Me: 2h 30m · 10 logs", "Bob: 2h · 8 logs"]);
    expect(logRows()).toHaveLength(0);
    expect(logsControl()?.getAttribute("aria-label")).toBe("Show work logs (30)");
    expect(container.textContent).not.toContain("Older work logs are not shown.");
  });

  it("opens the logs with the control and closes them with it again", async () => {
    render(standUps());
    await openLogs();
    expect(logRows()).toHaveLength(20);
    expect(byLabel("Delete 15m work log")).not.toBeNull();
    expect(container.textContent).toContain("Older work logs are not shown.");
    expect(logsControl()?.getAttribute("aria-label")).toBe("Hide work logs (30)");

    await openLogs();
    expect(logRows()).toHaveLength(0);
    expect(logsControl()?.getAttribute("aria-label")).toBe("Show work logs (30)");
  });

  it("raises the owner's row by a log just added and lowers it on its undo", async () => {
    render(standUps());
    await type("Time spent", "1h");
    await press("Log time");
    expect(personRows()).toEqual(["Me: 3h 30m · 11 logs", "Ann: 3h · 12 logs", "Bob: 2h · 8 logs"]);

    await press("Undo");
    expect(personRows()[1]).toBe("Me: 2h 30m · 10 logs");
  });

  it("says when the totals count only the latest logs", () => {
    render(standUps({ peopleLatest: 1000 }));
    expect(container.textContent).toContain("These totals count the latest 1000 work logs.");
    expect(logsControl()?.getAttribute("aria-label")).toBe("Show work logs (30+)");
  });

  it("shows an older server's time as the summary and the closed list control only", () => {
    const { people: _people, ...older } = standUps().time!;
    render({ ...standUps(), time: older } as WorkItemDetail);
    expect(personRows()).toEqual([]);
    expect(logRows()).toHaveLength(0);
    expect(logsControl()?.getAttribute("aria-label")).toBe("Show work logs (20+)");
  });
});

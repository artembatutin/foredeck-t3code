import appCss from "~/index.css?inline";
import {
  factoryFinished,
  factoryFleet,
  type FactoryFleetRow,
  factoryFleetRowMeta,
} from "@t3tools/client-runtime/fd/factory";
import {
  workBoardColumnOf,
  workBoardColumns,
  type WorkBoardWorkflows,
  type WorkListGroup,
} from "@t3tools/client-runtime/fd/work-management";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import {
  type FactoryDelivery,
  FactoryDeliveryId,
  factoryDeliveryItem,
} from "@t3tools/contracts/fd/factory";
import {
  WorkItemId,
  type WorkItemSummary,
  type WorkSource,
  WorkSourceId,
} from "@t3tools/contracts/fd/work-management";
import { createContext, useContext, useLayoutEffect, useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const world = vi.hoisted(() => ({
  /** Every Work write, as the server receives it. */
  writes: [] as Array<Record<string, unknown>>,
  /** The server's copy of the item: a write lands here and both screens read it back. */
  apply: (_patch: Record<string, unknown>) => {},
  /** The fleet a Work row's Factory signal reads, its own list's deliveries. */
  useFleet: (): unknown => null,
}));

vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: unknown) => async (call: { input: Record<string, unknown> }) => {
    if (command === "updateItem") {
      world.writes.push(call.input);
      world.apply(call.input);
    }
    return { _tag: "Success", value: null };
  },
}));
vi.mock("../../state/use-atom-query-runner", () => ({ useAtomQueryRunner: () => vi.fn() }));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (query: unknown) => ({
    data: query === "sources" ? { sources: [source] } : null,
    error: null,
  }),
}));
vi.mock("../../state/environments", () => ({
  useConnectedEnvironmentIds: () => [environmentId],
}));
vi.mock("../../state/entities", () => ({ useQuietThreadShell: () => null }));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => () => undefined,
}));
vi.mock("../work-management/state", async () => {
  const { Atom: Atoms } = await import("effect/reactivity");
  const workflows = Atoms.make((): WorkBoardWorkflows => ({
    statuses: new Map(),
    priorities: new Map(),
    waiting: false,
  }));
  return {
    workCommands: { updateItem: "updateItem", setStatus: "setStatus" },
    workEnvironment: { sources: () => "sources", workflows: () => workflows, detail: "detail" },
    useWorkReadable: () => true,
    useWorkSupport: () => new Map(),
    useWorkWritable: () => true,
  };
});
vi.mock("../work-management/useWorkToasts", () => ({
  useWorkToasts: () => ({ add: () => "toast" }),
}));
vi.mock("../work-management/WorkUnsentCommentMark", () => ({ WorkUnsentCommentMark: () => null }));
vi.mock("./state", async () => {
  const { Atom: Atoms } = await import("effect/reactivity");
  const command = { permissionAtom: () => Atoms.make(true) };
  return {
    factoryEnvironment: {
      resume: command,
      stop: command,
      cancel: command,
      rejectPlan: { permissionAtom: () => Atoms.make(false) },
      runOnModel: command,
    },
  };
});
vi.mock("./hooks", () => ({
  useFactoryDeliverState: () => ({ destination: { supported: false } }),
  useFactoryStart: () => async () => null,
  useFactoryFleet: () => world.useFleet(),
}));
vi.mock("./FactoryMergePullRequest", () => ({
  useFactoryMerge: () => ({ offered: false, merging: false, confirm: () => {}, dialog: null }),
  FactoryMergeButton: () => null,
}));

import { render } from "../../../test/render";
import { m } from "../../i18n/messages";
import { FdListRowGrid, FdListTable } from "../list-rows";
import { WorkItemRow, workMoveTargets } from "../work-management";
import { FinishedRecently } from "./FactoryFinishedSection";
import { FactoryFleetListRow } from "./FactoryFleetListRow";
import { FactoryRowEditingProvider } from "./FactoryItemRow";
import { FactoryUpNextRows } from "./FactoryUpNextRows";
import { FactoryWorkRowSignal } from "./FactoryWorkRowSignal";

const environmentId = EnvironmentId.make("env-a");
const projectId = ProjectId.make("project-a");
const sourceId = WorkSourceId.make("22222222-2222-4222-8222-222222222222");
const amy = { id: "amy", label: "Amy" };
const nowMs = Date.parse("2026-12-11T09:00:00.000Z");

const source = {
  sourceId,
  kind: "markdown",
  label: "Tasks",
  config: { kind: "markdown", directory: "tasks" },
  capabilities: {
    create: true,
    statuses: ["todo", "in_progress", "done", "cancelled"],
    fields: ["title", "priority", "assignee"],
    comments: "add",
    transitions: false,
    people: false,
  },
} as unknown as WorkSource;

const initialItem = {
  ref: { sourceId, itemId: WorkItemId.make("fd-1") },
  kind: "markdown",
  key: "fd-1",
  title: "Export the report",
  status: "in_progress",
  nativeStatus: null,
  blocked: false,
  priority: "high",
  labels: [],
  assignee: amy,
  parent: null,
  blockedBy: [],
  url: "https://example.test/fd-1",
  updatedAt: "2026-12-11T08:00:00.000Z",
  revision: "r1",
  invalid: null,
} as unknown as WorkItemSummary;

/** The item after a write, at the next revision, as the server returns it on the next read. */
const written = (item: WorkItemSummary, patch: Record<string, unknown>): WorkItemSummary => {
  const next: Record<string, unknown> = { ...item, revision: `${item.revision}+` };
  if ("priority" in patch) next.priority = patch.priority;
  if ("assignee" in patch) next.assignee = patch.assignee === null ? null : amy;
  if ("title" in patch) next.title = patch.title;
  return next as unknown as WorkItemSummary;
};

const deliveryOf = (
  item: WorkItemSummary,
  key: string,
  overrides: Partial<FactoryDelivery>,
): FactoryDelivery => ({
  deliveryId: FactoryDeliveryId.make(key),
  projectId,
  itemRef: item.ref,
  childIds: [],
  status: "running",
  rounds: { fix: 0, review: 0 },
  threads: {},
  receipts: [],
  reviews: [],
  stageRuns: [],
  item: factoryDeliveryItem(item),
  createdAt: "2026-12-10T08:00:00.000Z",
  updatedAt: "2026-12-10T08:00:00.000Z",
  ...overrides,
});

const columns = workBoardColumns([
  {
    sourceId,
    statuses: [
      { id: "todo", name: "To do", status: "todo" },
      { id: "in_progress", name: "In progress", status: "in_progress" },
      { id: "done", name: "Done", status: "done" },
    ],
  },
]);

/** The Factory page's table: a wide delivery column, whose times stand for the item's last change. */
const FACTORY_TABLE = { wideDelivery: true, without: ["updated"] } as const;

/** What `useFactoryFleet` returns, holding one delivery of the item. */
const fleetHolding = (rows: ReadonlyArray<FactoryFleetRow>) => ({
  environments: [{ environmentId, supported: true, deliveries: [] }],
  rows,
});
const FleetContext = createContext(fleetHolding([]));
world.useFleet = () => useContext(FleetContext);

/**
 * The Work list's rows and Factory's running, blocked, Up next and finished rows of one item. Each
 * Work row reads one delivery, as the list does: the blocked one in a flat list and under Needs
 * you, the running one under In progress.
 */
function Screens({ width }: { width: number }) {
  const [item, setItem] = useState(initialItem);
  // The mocked server writes into this screen's state, as a real write reaches both lists.
  useLayoutEffect(() => {
    world.apply = (patch) => setItem((current) => written(current, patch));
  }, []);
  const fleet = factoryFleet(
    [
      {
        environmentId,
        supported: true,
        deliveries: [
          deliveryOf(item, "running", {
            stage: { name: "author", kind: "agent" },
            createdAt: "2026-12-10T09:00:00.000Z",
          }),
          deliveryOf(item, "blocked", {
            status: "blocked",
            stage: { name: "verify", kind: "command" },
            needsYou: "Verify failed twice with the same failure.",
            blockReason: "repeated_failure",
          }),
        ],
      },
    ],
    m,
  );
  const running = fleet.find((row) => row.deliveryId === "running");
  const blocked = fleet.find((row) => row.deliveryId === "blocked");
  const finished = factoryFinished(
    [
      {
        environmentId,
        deliveries: [
          {
            deliveryId: FactoryDeliveryId.make("finished"),
            projectId,
            itemRef: item.ref,
            key: item.key,
            title: item.title,
            status: "done",
            pullRequest: { number: 9, url: "https://example.test/pull/9" },
            startedAt: "2026-12-11T07:00:00.000Z",
            endedAt: "2026-12-11T08:00:00.000Z",
            item: factoryDeliveryItem(item),
          },
        ],
      },
    ],
    nowMs,
    m,
  );
  const fleetRow = (row: typeof running, section: "running" | "needsYou") => (
    <FactoryFleetListRow
      row={row!}
      section={section}
      metaParts={factoryFleetRowMeta(row!, {
        project: "Alpha",
        environment: undefined,
        nowMs,
        resolve: m,
      }).filter((part) => part.kind !== "project")}
      sinceTitle="since"
      onOpen={() => undefined}
    />
  );
  // The list's own row: Factory's signal under its group.
  const workRow = (name: string, delivery: FactoryFleetRow, group: WorkListGroup | undefined) => (
    <FleetContext.Provider value={fleetHolding([delivery])}>
      <section aria-label={name}>
        <FdListTable>
          <FdListRowGrid>
            <WorkItemRow
              environmentId={environmentId}
              projectId={projectId}
              source={source}
              item={item}
              signal={null}
              rowSignal={FactoryWorkRowSignal}
              group={group}
              sourceCount={1}
              ownedLabels={[]}
              place={undefined}
              placeTitle={undefined}
              markDone={false}
              mention={null}
              priorityScheme={null}
              statusWorkflow={null}
              onMarkDone={async () => undefined}
              selected={false}
              onSelect={() => undefined}
              canWrite
              canMove
              onEdit={async (_environmentId, target, patch) => {
                world.writes.push({ ref: target.ref, ...patch });
                world.apply(patch);
                return { _tag: "success", value: null };
              }}
              suggestionsOf={() => [amy]}
              labelCountsOf={() => new Map()}
              statusMenuOf={() => ({
                move: workMoveTargets(
                  columns,
                  sourceId,
                  workBoardColumnOf(columns, item),
                  null,
                  (column) => column.name,
                ),
                loading: false,
                onMove: () => undefined,
              })}
            />
          </FdListRowGrid>
        </FdListTable>
      </section>
    </FleetContext.Provider>
  );
  return (
    <div className="flex flex-col gap-4" style={{ width }}>
      {workRow("Work", blocked!, undefined)}
      {workRow("Work, Needs you", blocked!, "needs-you")}
      {workRow("Work, In progress", running!, "in-progress")}
      <FactoryRowEditingProvider
        people={() => [item]}
        onStale={() => undefined}
        openItem={() => undefined}
      >
        <FdListTable {...FACTORY_TABLE}>
          <section aria-label="Running">
            <FdListRowGrid>{fleetRow(running, "running")}</FdListRowGrid>
          </section>
          <section aria-label="Blocked">
            <FdListRowGrid>{fleetRow(blocked, "needsYou")}</FdListRowGrid>
          </section>
          <section aria-label="Up next">
            <FactoryUpNextRows
              environmentId={environmentId}
              projectId={projectId}
              rows={[{ item: { ...item, status: "todo" }, source }]}
              waitingOpen={false}
              onWaitingOpenChange={() => undefined}
              removable={() => true}
              toasts={{ add: () => "toast" } as never}
              onOpen={() => undefined}
            />
          </section>
          <section aria-label="Finished">
            <FinishedRecently finished={finished} />
          </section>
        </FdListTable>
      </FactoryRowEditingProvider>
    </div>
  );
}

const appStyles = () => {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  return { [Symbol.dispose]: () => style.remove() };
};

const WORK_SCREENS = ["Work", "Work, Needs you", "Work, In progress"] as const;
const FACTORY_SCREENS = ["Running", "Blocked", "Up next", "Finished"] as const;
const SCREENS = [...WORK_SCREENS, ...FACTORY_SCREENS] as const;

const rowOf = (screen: (typeof SCREENS)[number]) =>
  document.querySelector<HTMLElement>(`section[aria-label="${screen}"] [role="listitem"]`)!;

/** Where one part of a row sits: its own box against its row's, so two lists can be compared. */
const placeOf = (row: HTMLElement, part: Element | null | undefined) => {
  if (part == null) return null;
  const outer = row.querySelector("[data-fd-row-aside-layout]")!.getBoundingClientRect();
  const inner = row.querySelector("[data-fd-row-aside]")!.getBoundingClientRect();
  const box = part.getBoundingClientRect();
  // The row's text ends where its aside starts; the aside's width is its own list's.
  return { left: Math.round(box.left - outer.left), right: Math.round(inner.left - box.right) };
};

const partsOf = (row: HTMLElement) => {
  return {
    // The item's status mark; the status badge of a Work row holds a smaller one of its own.
    glyph: [...row.querySelectorAll("[data-status-mark]")].find(
      (node) => node.closest("[data-fd-row-cells]") === null,
    ),
    key: [...row.querySelectorAll(".font-mono")].find((node) => node.textContent?.includes("fd-1")),
    title: [...row.querySelectorAll("button, span")].find(
      (node) => node.textContent === "Export the report",
    ),
    cells: [...row.querySelectorAll("[data-fd-row-cell]")].map((cell) =>
      cell.getAttribute("data-fd-row-cell"),
    ),
    status: row.querySelector('[data-fd-row-cell="status"] [data-slot="badge"]'),
    priority: row.querySelector("[data-row-control='priority']"),
    assignee: row.querySelector("[data-row-control='assignee']"),
    time: row.querySelector("time[datetime='2026-12-11T08:00:00.000Z']"),
  };
};

const mount = async (width = 900) => {
  world.writes.length = 0;
  return render(<Screens width={width} />, { router: false });
};

describe("one item on the Work and Factory lists", () => {
  it("draws its status mark, key, title, priority and assignee alike, each page's fields in its own columns", async () => {
    using _styles = appStyles();
    await using _screen = await mount();
    const work = rowOf("Work");
    const reference = partsOf(work);
    const top = (node: Element | null | undefined) => node!.getBoundingClientRect().top;
    for (const screen of SCREENS) {
      const row = rowOf(screen);
      const parts = partsOf(row);
      expect(parts.key?.textContent, screen).toContain("fd-1");
      expect(parts.title, screen).toBeDefined();
      expect(parts.priority?.textContent, screen).toBe("High");
      expect(parts.assignee?.getAttribute("aria-label"), screen).toBe("Assignee: Amy");
      // The glyph is the item's own status, not the delivery's: Up next lists it as To do.
      const mark = parts.glyph?.getAttribute("data-status-mark");
      const workMark = reference.glyph?.getAttribute("data-status-mark");
      expect(mark, screen).toBeTruthy();
      if (screen === "Up next") expect(mark).not.toBe(workMark);
      else expect(mark, screen).toBe(workMark);
      // Up next's place before the key moves its title along.
      for (const part of screen === "Up next"
        ? (["glyph", "key"] as const)
        : (["glyph", "key", "title"] as const)) {
        expect(placeOf(row, parts[part])?.left, `${screen} ${part}`).toBe(
          placeOf(work, reference[part])?.left,
        );
      }
      // The key and title share the first line; the fields are a line of cells under it.
      expect(Math.abs(top(parts.key) - top(parts.title)), screen).toBeLessThan(6);
      expect(top(parts.priority), screen).toBeGreaterThan(top(parts.title));
      expect(Math.abs(top(parts.assignee) - top(parts.priority)), screen).toBeLessThan(6);
    }
    for (const screen of WORK_SCREENS) {
      const row = rowOf(screen);
      const parts = partsOf(row);
      expect(parts.cells, screen).toEqual([
        "status",
        "priority",
        "assignee",
        "delivery",
        "updated",
        "labels",
      ]);
      // The status leads the cells and opens the statuses the item can move to.
      expect(parts.status?.textContent, screen).toBe("In progress");
      expect(parts.status?.closest("[data-row-control='status']"), screen).not.toBeNull();
      for (const part of ["status", "priority", "assignee"] as const) {
        expect(placeOf(row, parts[part])?.left, `${screen} ${part}`).toBe(
          placeOf(work, reference[part])?.left,
        );
      }
      expect(placeOf(row, parts.priority)!.left, screen).toBeGreaterThan(
        placeOf(row, parts.status)!.left,
      );
    }
    const running = rowOf("Running");
    for (const screen of FACTORY_SCREENS) {
      const row = rowOf(screen);
      const parts = partsOf(row);
      // The delivery says when it moved, so Factory's table has no column of the item's last change.
      expect(parts.cells, screen).toEqual(["status", "priority", "assignee", "delivery", "labels"]);
      expect(parts.status?.textContent, screen).toBe(
        screen === "Up next" ? "To do" : "In progress",
      );
      expect(parts.status?.closest("[data-row-control='status']"), screen).not.toBeNull();
      for (const part of ["status", "priority", "assignee"] as const) {
        expect(placeOf(row, parts[part])?.left, `${screen} ${part}`).toBe(
          placeOf(running, partsOf(running)[part])?.left,
        );
      }
      expect(placeOf(row, parts.assignee)!.left, screen).toBeGreaterThan(
        placeOf(row, parts.priority)!.left,
      );
    }
    // Up next keeps its place before the key, in the reference slot.
    expect(rowOf("Up next").querySelector("[data-row-place]")?.textContent).toBe("1");
    // The status is a row's one badge; a delivery's state is in its own cell. Work's glyph carries
    // its tone, where a group's header may leave no word of it.
    for (const screen of SCREENS) {
      expect(rowOf(screen).querySelectorAll('[data-slot="badge"]'), screen).toHaveLength(1);
      const tone = rowOf(screen).querySelector("[data-row-glyph-tone]");
      expect(tone !== null, screen).toBe(screen.startsWith("Work"));
    }
  });

  it("starts a narrow row's cells under its key, wrapped, on both pages", async () => {
    using _styles = appStyles();
    await using _screen = await mount(400);
    for (const screen of SCREENS) {
      const row = rowOf(screen);
      const parts = partsOf(row);
      const first = parts.status;
      expect(first, screen).not.toBeNull();
      expect(placeOf(row, first)?.left, screen).toBe(placeOf(row, parts.key)?.left);
      expect(first!.getBoundingClientRect().top, screen).toBeGreaterThan(
        parts.title!.getBoundingClientRect().top,
      );
      // Nothing is cut off: the cells take as many lines as they need inside the row.
      const cells = row.querySelector<HTMLElement>("[data-fd-row-cells]")!;
      expect(cells.scrollWidth, screen).toBeLessThanOrEqual(cells.clientWidth);
    }
  });

  it("starts each finished row's delivery after its priority and assignee, and its labels after that, in columns", async () => {
    using _styles = appStyles();
    const finishedOf = (
      key: string,
      number: number,
      labels: ReadonlyArray<string>,
      priority: string | null,
      assignee: typeof amy | null,
    ) => {
      const item = {
        ...initialItem,
        ref: { sourceId, itemId: WorkItemId.make(key) },
        key,
        title: `Title of ${key}`,
        priority,
        assignee,
        labels,
      } as unknown as WorkItemSummary;
      return {
        deliveryId: FactoryDeliveryId.make(key),
        projectId,
        itemRef: item.ref,
        key,
        title: item.title,
        status: "done" as const,
        pullRequest: { number, url: `https://example.test/pull/${number}` },
        startedAt: "2026-12-11T07:00:00.000Z",
        endedAt: number === 435 ? "2026-12-11T08:00:00.000Z" : "2026-12-11T08:30:00.000Z",
        item: factoryDeliveryItem(item),
      };
    };
    const finished = factoryFinished(
      [
        {
          environmentId,
          deliveries: [
            finishedOf("fd-2", 435, ["work", "design"], "medium", amy),
            finishedOf("fd-3", 1431, ["settings", "work", "factory", "design"], "low", null),
            // Without a priority or an assignee, its delivery still starts in the column.
            finishedOf("fd-4", 1432, ["work", "factory", "design"], null, null),
          ],
        },
      ],
      nowMs,
      m,
    );
    await using _screen = await render(
      <div style={{ width: 1000 }}>
        <FactoryRowEditingProvider
          people={() => []}
          onStale={() => undefined}
          openItem={() => undefined}
        >
          <FdListTable {...FACTORY_TABLE}>
            <FinishedRecently finished={finished} />
          </FdListTable>
        </FactoryRowEditingProvider>
      </div>,
      { router: false },
    );
    const rows = [...document.querySelectorAll<HTMLElement>('[role="listitem"]')];
    expect(rows).toHaveLength(3);
    const partsOfRow = (row: HTMLElement) => {
      // Each is measured by its column's cell, which a row without the field keeps blank.
      const priority = row.querySelector('[data-fd-row-cell="priority"]')!;
      const assignee = row.querySelector('[data-fd-row-cell="assignee"]')!;
      const delivery = row.querySelector('[data-fd-row-cell="delivery"] [data-row-delivery]');
      const labels = row.querySelector('[data-fd-row-cell="labels"] [data-row-labels]');
      expect(delivery?.textContent).toContain("Merged");
      expect(labels?.textContent).toContain("design");
      return { priority, assignee, delivery: delivery!, labels: labels! };
    };
    const left = (node: Element) => node.getBoundingClientRect().left;
    const all = rows.map(partsOfRow);
    const [first, second] = all;
    for (const parts of all) {
      // One line: the priority, the assignee, then the delivery, then the labels.
      expect(left(parts.assignee)).toBeGreaterThan(left(parts.priority));
      expect(left(parts.delivery)).toBeGreaterThan(left(parts.assignee));
      expect(left(parts.labels)).toBeGreaterThan(left(parts.delivery));
      const top = (node: Element) => node.getBoundingClientRect().top;
      expect(Math.abs(top(parts.labels) - top(parts.delivery))).toBeLessThan(4);
    }
    for (const parts of all) {
      expect(Math.abs(left(parts.priority) - left(first!.priority))).toBeLessThanOrEqual(1);
      expect(Math.abs(left(parts.delivery) - left(first!.delivery))).toBeLessThanOrEqual(1);
      expect(Math.abs(left(parts.labels) - left(first!.labels))).toBeLessThanOrEqual(1);
    }
    expect(second).toBeDefined();
    // The labels start after every row's delivery, which its column holds.
    for (const parts of all) {
      for (const other of all) {
        expect(left(parts.labels)).toBeGreaterThanOrEqual(
          other.delivery.getBoundingClientRect().right,
        );
      }
    }
  });

  it("opens the item's statuses from a Factory row's status", async () => {
    using _styles = appStyles();
    await using _screen = await mount();
    for (const screen of FACTORY_SCREENS) {
      await userEvent.click(
        rowOf(screen).querySelector<HTMLElement>("[data-row-control='status']")!,
      );
      const current = page.getByRole("menuitem", {
        name: screen === "Up next" ? "To do" : "In progress",
      });
      await expect.element(current).toHaveAttribute("aria-current", "true");
      await expect.element(page.getByRole("menuitem", { name: "Done" })).toBeVisible();
      await userEvent.keyboard("{Escape}");
      await expect.element(current).not.toBeInTheDocument();
    }
  });

  it("draws a delivery's pipeline in its row, naming every step only where the column has room", async () => {
    using _styles = appStyles();
    const namesShown = () =>
      [...rowOf("Running").querySelectorAll<HTMLElement>("[data-stage-name]")]
        .filter((name) => name.getBoundingClientRect().width > 1)
        .map((name) => name.textContent);
    for (const [width, names] of [
      [1200, ["Author", "Verify", "Review", "Pull request", "Merge"]],
      [400, ["Author"]],
    ] as const) {
      await using _screen = await mount(width);
      expect(namesShown(), `${width}`).toEqual(names);
      for (const screen of ["Running", "Blocked"] as const) {
        const cell = rowOf(screen).querySelector<HTMLElement>('[data-fd-row-cell="delivery"]')!;
        const list = cell.querySelector('[role="list"]')!.getBoundingClientRect();
        expect(list.right, `${screen} ${width}`).toBeLessThanOrEqual(
          cell.getBoundingClientRect().right + 0.5,
        );
      }
    }
  });

  it("gives a Work row its delivery's state: a glyph tone and a word", async () => {
    using _styles = appStyles();
    await using _screen = await mount();
    const toneOf = (screen: Parameters<typeof rowOf>[0]) =>
      rowOf(screen).querySelector("[data-row-glyph-tone]")?.getAttribute("data-row-glyph-tone");
    const wordOf = (screen: Parameters<typeof rowOf>[0]) =>
      rowOf(screen).querySelector("[data-row-delivery] [data-row-delivery-state]")?.textContent;
    for (const screen of ["Work", "Work, Needs you"] as const) {
      expect(toneOf(screen), screen).toBe("attention");
      expect(wordOf(screen), screen).toBe("Blocked");
      // Why it waits sits under the meta, as the Factory row's reason does.
      const priority = rowOf(screen).querySelector("[data-row-control='priority']")!;
      const line = rowOf(screen).querySelector("[data-row-delivery-line]");
      // It leads with what clears the block, and why it stopped follows.
      expect(line?.textContent, screen).toMatch(
        /^Resume to start again from verify.*Factory stopped/,
      );
      expect(line!.getBoundingClientRect().top, screen).toBeGreaterThan(
        priority.getBoundingClientRect().bottom - 1,
      );
    }
    // Under In progress the running delivery gives the glyph its tone and the meta its stage.
    expect(toneOf("Work, In progress")).toBe("active");
    expect(wordOf("Work, In progress")).toBe("Author");
  });

  it("changes the priority from a Factory row, and Work shows it", async () => {
    using _styles = appStyles();
    await using _screen = await mount();
    const control = rowOf("Running").querySelector<HTMLElement>("[data-row-control='priority']")!;
    await userEvent.click(control);
    await userEvent.click(page.getByRole("menuitemradio", { name: "Low" }));
    expect(world.writes).toEqual([{ ref: initialItem.ref, priority: "low" }]);
    for (const screen of SCREENS) {
      await expect
        .poll(() => rowOf(screen).querySelector("[data-row-control='priority']")?.textContent)
        .toBe("Low");
    }
  });

  it("changes the assignee from a Work row, and every Factory row shows it", async () => {
    using _styles = appStyles();
    await using _screen = await mount();
    const assigneeOf = (screen: (typeof SCREENS)[number]) =>
      rowOf(screen).querySelector("[data-row-meta-assignee]")?.textContent ?? null;
    for (const screen of SCREENS) expect(assigneeOf(screen)).toContain("Amy");
    await userEvent.click(
      rowOf("Work").querySelector<HTMLElement>("[data-row-control='assignee']")!,
    );
    await userEvent.click(page.getByRole("option", { name: "Unassign" }));
    expect(world.writes).toEqual([{ ref: initialItem.ref, assignee: null }]);
    for (const screen of SCREENS) {
      await expect.poll(() => assigneeOf(screen) ?? "").not.toContain("Amy");
    }
  });

  it("renames from a Factory row's right-click menu, and Work shows the title", async () => {
    using _styles = appStyles();
    await using _screen = await mount();
    const row = rowOf("Blocked");
    await userEvent.click(row.querySelector<HTMLElement>("[data-fd-row-aside-layout] button")!, {
      button: "right",
    });
    await userEvent.click(page.getByRole("menuitem", { name: "Rename" }));
    const field = page.getByRole("textbox", { name: "Title of fd-1" });
    await userEvent.fill(field, "Export the yearly report");
    await userEvent.keyboard("{Enter}");
    expect(world.writes).toEqual([
      { ref: initialItem.ref, title: "Export the yearly report", expectedRevision: "r1" },
    ]);
    await expect
      .element(
        page
          .getByRole("region", { name: "Work", exact: true })
          .getByText("Export the yearly report"),
      )
      .toBeVisible();
  });

  it("opens one menu from a right-click and from ⋯ on both screens, the screen's own moves last", async () => {
    using _styles = appStyles();
    await using _screen = await mount();
    const entries = async () => {
      const menu = page.getByRole("menu", { name: "Actions for fd-1" });
      await expect.element(menu).toBeVisible();
      const names = [...menu.element().querySelectorAll('[role="menuitem"]')].map(
        (node) => node.textContent,
      );
      await userEvent.keyboard("{Escape}");
      await expect.element(menu).not.toBeInTheDocument();
      return names;
    };
    const menus = new Map<string, ReadonlyArray<string | null>>();
    for (const screen of ["Work", "Running"] as const) {
      const row = rowOf(screen);
      await userEvent.click(row.querySelector<HTMLElement>("[data-fd-row-aside-layout] button")!, {
        button: "right",
      });
      const fromRightClick = await entries();
      await userEvent.click(
        row.querySelector<HTMLElement>('[data-fd-row-aside-part="menu"] button')!,
      );
      const fromButton = await entries();
      expect(fromButton, screen).toEqual(fromRightClick);
      expect(fromRightClick.slice(0, 4), screen).toEqual([
        "Priority",
        "Assignee",
        "Status",
        "Rename",
      ]);
      menus.set(screen, fromRightClick);
    }
    expect(menus.get("Work")?.slice(4)).toEqual(["Copy link"]);
    expect(menus.get("Running")?.slice(4)).toEqual([
      "Stop after this stage",
      "Open item",
      "Cancel delivery",
    ]);
  });
});

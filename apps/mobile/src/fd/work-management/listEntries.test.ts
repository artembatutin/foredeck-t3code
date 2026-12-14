import { workItemSignal } from "@t3tools/client-runtime/fd/work-management";
import type { WorkItemSummary } from "@t3tools/contracts/fd/work-management";
import { describe, expect, it } from "vite-plus/test";

import { workListEntries } from "./listEntries";

type Item = Pick<WorkItemSummary, "status" | "held" | "assignedToOther"> & {
  blocked?: boolean;
};
const row = (key: string, item: Item) => ({
  key,
  item,
  signal: workItemSignal(item, undefined, () => undefined),
});
const rows = [
  row("not-started", { status: "todo" }),
  row("done", { status: "done" }),
  row("working", { status: "in_progress" }),
  row("held", {
    status: "in_progress",
    held: { outcome: "finished", ended: "delivery", at: "2026-12-01T00:00:00.000Z" },
  }),
  row("queued", { status: "todo" }),
];
const reads = { openMore: false, closedRead: true, closedMore: false };
const shape = (entries: ReturnType<typeof workListEntries<(typeof rows)[number]>>) =>
  entries.map((entry) =>
    entry.kind === "header"
      ? `# ${entry.group} ${entry.count}${entry.total === null ? "" : ` of ${entry.total}`}`
      : entry.kind === "row"
        ? entry.key
        : `(${entry.kind})`,
  );

describe("the mobile Work list's entries", () => {
  it("puts a held item under Needs you and a done one under Done, in web's order", () => {
    expect(
      shape(
        workListEntries(rows, {
          grouped: true,
          hintOf: () => null,
          open: () => true,
          doneUnread: false,
          reads,
        }),
      ),
    ).toEqual([
      "# needs-you 1",
      "held",
      "# in-progress 1",
      "working",
      "# not-started 2",
      "not-started",
      "queued",
      "# done 1",
      "done",
    ]);
  });

  it("lists Not started's items that wait on an open item after those that can start", () => {
    const listed = [
      row("waits", { status: "todo", blocked: true }),
      row("ready", { status: "todo" }),
      row("busy-waits", { status: "in_progress", blocked: true }),
      row("busy", { status: "in_progress" }),
    ];
    expect(
      shape(
        workListEntries(listed, {
          grouped: true,
          hintOf: () => null,
          open: () => true,
          doneUnread: false,
          reads,
        }),
      ),
    ).toEqual(["# in-progress 2", "busy-waits", "busy", "# not-started 2", "ready", "waits"]);
  });

  it("files a row by the hint another feature gives, and leaves a folded group's rows out", () => {
    expect(
      shape(
        workListEntries(rows, {
          grouped: true,
          hintOf: (item) =>
            rows.find((entry) => entry.key === "queued")!.item === item ? "queued" : null,
          open: (group) => group !== "done",
          doneUnread: false,
          reads,
        }),
      ),
    ).toEqual([
      "# needs-you 1",
      "held",
      "# in-progress 1",
      "working",
      "# queued 1",
      "queued",
      "# not-started 1",
      "not-started",
      "# done 1",
    ]);
  });

  it("keeps a folded Done with no count while its first page is unread", () => {
    const open = rows.filter((entry) => entry.item.status !== "done");
    expect(
      shape(
        workListEntries(open, {
          grouped: true,
          hintOf: () => null,
          open: (group) => group !== "done",
          doneUnread: true,
          reads: { openMore: false, closedRead: false, closedMore: false },
        }),
      ).at(-1),
    ).toBe("# done null");
  });

  it("lists a filtered view flat, with no headers", () => {
    expect(
      shape(
        workListEntries(rows, {
          grouped: false,
          hintOf: () => null,
          open: () => true,
          doneUnread: true,
          reads,
        }),
      ),
    ).toEqual(rows.map((entry) => entry.key));
  });

  it("leads with nothing open where the open read listed none, flat or grouped", () => {
    const done = rows.filter((entry) => entry.item.status === "done");
    const input = {
      hintOf: () => null,
      open: () => false,
      doneUnread: true,
      reads: { openMore: false, closedRead: false, closedMore: false },
      nothingOpen: true,
    };
    expect(shape(workListEntries([], { ...input, grouped: true }))).toEqual([
      "(nothing-open)",
      "# done null",
    ]);
    expect(shape(workListEntries(done, { ...input, grouped: false }))).toEqual([
      "(nothing-open)",
      "done",
    ]);
  });

  it("puts a loading line under an open Done until its first page is read", () => {
    const open = rows.filter((entry) => entry.item.status !== "done");
    const input = {
      grouped: true,
      hintOf: () => null,
      open: () => true,
      doneUnread: true,
      reads: { openMore: false, closedRead: false, closedMore: false },
    };
    expect(shape(workListEntries(open, input)).slice(-2)).toEqual(["# done null", "(loading)"]);
    expect(
      shape(workListEntries(open, { ...input, open: (group) => group !== "done" })).at(-1),
    ).toBe("# done null");
  });

  it("gives Done the whole count its sources counted, and no other group one", () => {
    const entries = workListEntries(rows, {
      grouped: true,
      hintOf: () => null,
      open: () => true,
      doneUnread: false,
      reads: { openMore: false, closedRead: true, closedMore: true, closedTotal: 411 },
    });
    expect(shape(entries).filter((entry) => entry.startsWith("#"))).toEqual([
      "# needs-you 1",
      "# in-progress 1",
      "# not-started 2",
      "# done 1 of 411",
    ]);
  });
});

import { workItemSignal } from "@t3tools/client-runtime/fd/work-management";
import type { WorkItemSummary } from "@t3tools/contracts/fd/work-management";
import { describe, expect, it } from "vite-plus/test";

import { workListEntries } from "./listEntries";

type Item = Pick<WorkItemSummary, "status" | "held" | "assignedToOther">;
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
  entries.map((entry) => (entry.kind === "header" ? `# ${entry.group} ${entry.count}` : entry.key));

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
});

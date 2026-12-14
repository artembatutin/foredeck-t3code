import { ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  type WorkThreadDelivery,
  workLinkedThreadGroups,
  workSettledThreadsLine,
} from "./linkedThreadGroups.ts";

const link = (id: string) => ({ threadId: ThreadId.make(id) });
const links = [link("old-a"), link("chat"), link("old-b"), link("new-author"), link("older")];
const answers: Record<string, WorkThreadDelivery> = {
  "old-a": { deliveryId: "d2", role: "Author", latest: false },
  "old-b": { deliveryId: "d2", role: "Reviewer", latest: false },
  older: { deliveryId: "d1", role: "Author", latest: false },
  "new-author": { deliveryId: "d3", role: "Author", latest: true },
};

describe("workLinkedThreadGroups", () => {
  it("lists the threads as they are without an answer", () => {
    expect(workLinkedThreadGroups(links, null)).toEqual({
      settled: null,
      shown: links.map((entry) => ({ link: entry, role: null })),
      earlier: [],
    });
  });

  it("puts the latest delivery's threads first by role, then loose ones, earlier ones folded", () => {
    const groups = workLinkedThreadGroups(links, (threadId) => answers[threadId] ?? null);
    expect(groups.shown).toEqual([
      { link: link("new-author"), role: "Author" },
      { link: link("chat"), role: null },
    ]);
    expect(groups.earlier).toEqual([
      { link: link("old-a"), role: "Author" },
      { link: link("old-b"), role: "Reviewer" },
      { link: link("older"), role: "Author" },
    ]);
  });

  it("folds the latest delivery's threads once every one settled, saying how it ended", () => {
    const at = "2026-12-06T10:00:00.000Z";
    const settledLinks = [
      { threadId: ThreadId.make("author"), settledAt: at },
      { threadId: ThreadId.make("chat") },
      { threadId: ThreadId.make("reviewer"), settledAt: at },
      { threadId: ThreadId.make("old-author") },
    ];
    const ended = { outcome: "delivered" as const, at };
    const deliveries: Record<string, WorkThreadDelivery> = {
      author: { deliveryId: "d2", role: "Author", latest: true, ended },
      reviewer: { deliveryId: "d2", role: "Reviewer", latest: true, ended },
      "old-author": { deliveryId: "d1", role: "Author", latest: false },
    };
    const groups = workLinkedThreadGroups(settledLinks, (threadId) => deliveries[threadId] ?? null);
    expect(groups.settled).toEqual({
      rows: [
        { link: settledLinks[0], role: "Author" },
        { link: settledLinks[2], role: "Reviewer" },
      ],
      roles: ["Author", "Reviewer"],
      ended,
    });
    expect(groups.shown).toEqual([{ link: settledLinks[1], role: null }]);
    expect(groups.earlier).toEqual([{ link: settledLinks[3], role: "Author" }]);
  });

  it("keeps the latest delivery's threads listed while one of them has not settled", () => {
    const partly = [
      { threadId: ThreadId.make("author"), settledAt: "2026-12-06T10:00:00.000Z" },
      { threadId: ThreadId.make("reviewer") },
    ];
    const groups = workLinkedThreadGroups(partly, (threadId) => ({
      deliveryId: "d1",
      role: threadId === "author" ? "Author" : "Reviewer",
      latest: true,
    }));
    expect(groups.settled).toBeNull();
    expect(groups.shown.map((row) => row.link)).toEqual(partly);
  });
});

describe("workSettledThreadsLine", () => {
  const rows = (count: number) =>
    Array.from({ length: count }, (_, index) => ({ link: link(`t${index}`), role: "Author" }));
  const ended = { outcome: "delivered", at: "2026-12-06T10:00:00.000Z" } as const;

  it("counts an ended delivery's threads and names their roles, leaving how it ended to Factory", () => {
    expect(workSettledThreadsLine({ rows: rows(2), roles: ["Reviewer", "Author"], ended })).toBe(
      "2 threads · Reviewer, Author",
    );
    expect(workSettledThreadsLine({ rows: rows(1), roles: ["Author"], ended })).toBe(
      "1 thread · Author",
    );
  });

  it("says the threads settled while the delivery has not ended", () => {
    expect(workSettledThreadsLine({ rows: rows(2), roles: ["Author"], ended: null })).toBe(
      "Settled · Author",
    );
  });
});

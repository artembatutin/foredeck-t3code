import { ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { type WorkThreadDelivery, workLinkedThreadGroups } from "./linkedThreadGroups";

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
});

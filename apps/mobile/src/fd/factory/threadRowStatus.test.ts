import { describe, expect, it } from "vite-plus/test";

import { factoryThreadRowStatus } from "./threadRowStatus";

const DONE = { label: "Done" };
const WORKING = { label: null };

describe("factoryThreadRowStatus", () => {
  it("puts a running delivery's stage in place of the author row's Done or Waiting, muted", () => {
    const review = { word: "Review", tone: "idle" } as const;
    for (const [status, own] of [
      ["ready", DONE],
      ["ready", undefined],
      ["waiting", WORKING],
    ] as const) {
      expect(factoryThreadRowStatus(status, review, own)).toMatchObject({
        label: "Review",
        className: "text-foreground-muted",
      });
    }
  });

  it("puts Blocked there in the warning tone", () => {
    expect(factoryThreadRowStatus("ready", { word: "Blocked", tone: "yours" }, DONE)).toMatchObject(
      { label: "Blocked", className: "text-warning-foreground" },
    );
  });

  it("keeps the row's own status with no delivery word, and while the thread itself is busy", () => {
    expect(factoryThreadRowStatus("ready", null, DONE)).toBe(DONE);
    expect(factoryThreadRowStatus("working", { word: "Author", tone: "idle" }, WORKING)).toBe(
      WORKING,
    );
  });
});

import { mFallback } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import {
  factoryElapsedLabel,
  factoryFleetRowLine,
  factoryFleetRowReason,
  factoryRowState,
} from "./fleetRow.ts";

describe("factoryFleetRowReason", () => {
  it("keeps a reason that names no error class as the server wrote it", () => {
    expect(factoryFleetRowReason("Verify failed twice.", "Verify", mFallback)).toBe(
      "Verify failed twice.",
    );
  });

  it("drops a tag that follows a sentence, and says which stage failed for a tag alone", () => {
    expect(
      factoryFleetRowReason(
        "Factory could not open the pull request (FactoryPullRequestNotOpenedError).",
        "Pull request",
        mFallback,
      ),
    ).toBe("Factory could not open the pull request.");
    expect(
      factoryFleetRowReason("FactoryPullRequestNotOpenedError", "Pull request", mFallback),
    ).toBe("Pull request failed. Open the item for details.");
    expect(factoryFleetRowReason("Failed: SomeError", undefined, mFallback)).toBe(
      "A step failed. Open the item for details.",
    );
  });
});

describe("factoryFleetRowLine", () => {
  const row = { stage: "Pull request", stages: [], needsYou: undefined, capacityNote: undefined };

  it("prefers a pull request waiting for its owner, then why it needs you, then its slot wait", () => {
    expect(
      factoryFleetRowLine({
        ...row,
        pullRequestLine: "PR #7 · verify passed",
        needsYou: "Factory is waiting for your decision.",
        capacityNote: "Waiting for a project assistant slot",
      }),
    ).toBe("PR #7 · verify passed");
    expect(
      factoryFleetRowLine({
        ...row,
        needsYou: "Factory is waiting for your decision.",
        capacityNote: "Waiting for a project assistant slot",
      }),
    ).toBe("Factory is waiting for your decision.");
    expect(
      factoryFleetRowLine({ ...row, capacityNote: "Waiting for a project assistant slot" }),
    ).toBe("Waiting for a project assistant slot");
    expect(factoryFleetRowLine(row)).toBeUndefined();
  });

  it("drops an error class name from the reason it says", () => {
    expect(
      factoryFleetRowLine({
        ...row,
        needsYou: "Factory could not open the pull request (FactoryPullRequestNotOpenedError).",
      }),
    ).toBe("Factory could not open the pull request.");
  });
});

describe("factoryElapsedLabel", () => {
  const since = "2026-10-26T09:00:00.000Z";
  const at = (ms: number) => factoryElapsedLabel(since, Date.parse(since) + ms);

  it("says how long since compactly, in its largest whole unit", () => {
    expect(at(-1_000)).toBe("just now");
    expect(at(3_000)).toBe("just now");
    expect(at(40_000)).toBe("40s");
    expect(at(5 * 60_000)).toBe("5m");
    expect(at(3 * 3_600_000 + 59 * 60_000)).toBe("3h");
    expect(at(49 * 3_600_000)).toBe("2d");
    expect(factoryElapsedLabel("not a time", 0)).toBe("");
  });
});

describe("factoryRowState", () => {
  const stages = (state: "current" | "failed", key: "author" | "verify" = "verify") => [
    { key, label: key === "verify" ? "Verify" : "Author", state, note: undefined },
  ];
  const base = {
    stage: "Verify",
    stages: stages("current"),
    deliveryStatus: "running" as const,
    presentation: { word: "Running", tone: "working" as const, yours: false },
    needsYou: undefined,
    capacityNote: undefined,
    pullRequestLine: undefined,
    answer: undefined,
    blockedLine: undefined,
    action: null,
  };
  const blocked = {
    ...base,
    deliveryStatus: "blocked" as const,
    presentation: { word: "Blocked", tone: "yours" as const, yours: true },
  };
  const said = (row: Parameters<typeof factoryRowState>[0]) => {
    const { phrase, tone, reason } = factoryRowState(row);
    return [phrase, tone, reason];
  };

  it("names a running delivery's stage, and nothing more", () => {
    expect(said(base)).toEqual(["Verify", "working", undefined]);
  });

  it("says which stage broke, its reason without the words the phrase just said", () => {
    expect(
      said({ ...blocked, stages: stages("failed"), needsYou: "Verify failed twice in a row." }),
    ).toEqual(["Verify failed", "failed", "twice in a row."]);
    expect(
      said({
        ...blocked,
        stage: "Author",
        stages: stages("failed", "author"),
        needsYou: "The branch does not settle.",
      }),
    ).toEqual(["Author stopped", "failed", "The branch does not settle."]);
  });

  it("puts what the owner is asked before how the delivery stopped", () => {
    expect(
      said({ ...blocked, needsYou: "Stopped.", blockedLine: { ask: true, text: "Pick a name" } }),
    ).toEqual(["Asks you", "yours", "Pick a name"]);
  });

  it("says only that a delivery is ready to merge, its line left to the hover", () => {
    const row = { ...base, pullRequestLine: "#7 · 3 files" };
    expect(said(row)).toEqual(["Ready to merge", "yours", undefined]);
    expect(factoryRowState(row).detail).toEqual(["#7 · 3 files"]);
  });
});

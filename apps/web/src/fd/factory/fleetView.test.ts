import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { describe, expect, it } from "vite-plus/test";

import { m } from "../../i18n/messages";
import {
  factoryFleetRowMeta,
  factoryFleetRowPresentation,
  factoryFleetRowReason,
  factoryFleetRowTarget,
} from "./fleetView";

describe("factoryFleetRowTarget", () => {
  it("opens the row's item in the All view of the delivery's project", () => {
    const sourceId = WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4");
    expect(
      factoryFleetRowTarget({
        environmentId: EnvironmentId.make("env-b"),
        projectId: ProjectId.make("project-b"),
        itemRef: { sourceId, itemId: WorkItemId.make("fd-7k3qa2") },
      }),
    ).toEqual({
      to: "/work",
      search: {
        project: "env-b:project-b",
        item: "6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4:fd-7k3qa2",
        view: "all",
      },
    });
  });
});

describe("factoryFleetRowMeta", () => {
  const startedAt = "2026-10-26T09:00:00.000Z";
  const nowMs = Date.parse("2026-10-26T11:15:00.000Z");
  const context = { project: "Alpha", environment: undefined, nowMs, resolve: m };
  const texts = (parts: ReadonlyArray<{ text: string }>) => parts.map((part) => part.text);
  const base = {
    stage: undefined,
    stages: [],
    stageStartedAt: undefined,
    deliveryStatus: "running" as const,
    startedAt,
    updatedAt: startedAt,
    needsYou: undefined,
    capacityNote: undefined,
  };
  const at = (label: string, state: "current" | "failed") => [
    { key: "author" as const, label: "Author", state: "done" as const, note: undefined },
    { key: "verify" as const, label, state, note: undefined },
  ];

  it("lists the project, stage, how long it has been blocked and the reason of a blocked delivery", () => {
    const blockedAt = "2026-10-26T10:15:00.000Z";
    const parts = factoryFleetRowMeta(
      {
        ...base,
        stage: "Verify",
        stages: at("Verify", "failed"),
        deliveryStatus: "blocked",
        updatedAt: blockedAt,
        needsYou: "Verify failed twice with the same failure.",
      },
      context,
    );
    expect(parts).toEqual([
      { kind: "project", text: "Alpha" },
      { kind: "stage", text: "Verify" },
      { kind: "elapsed", text: "blocked 1h", since: blockedAt },
      { kind: "reason", text: "Verify failed twice with the same failure." },
    ]);
  });

  it("times a running delivery from its newest stage attempt", () => {
    const stageStartedAt = "2026-10-26T11:10:00.000Z";
    const parts = factoryFleetRowMeta(
      { ...base, stage: "Repair", stages: at("Verify", "current"), stageStartedAt },
      context,
    );
    expect(parts).toEqual([
      { kind: "project", text: "Alpha" },
      { kind: "stage", text: "Verify" },
      { kind: "elapsed", text: "5m", since: stageStartedAt },
    ]);
  });

  it("says a pull request waiting for its owner in the line its item's card shows", () => {
    const parts = factoryFleetRowMeta(
      { ...base, pullRequestLine: "PR #7 · verify passed · review: no findings" },
      context,
    );
    expect(parts.at(-1)).toEqual({
      kind: "reason",
      text: "PR #7 · verify passed · review: no findings",
    });
  });

  it("leaves out the stage before the first stage starts", () => {
    const parts = factoryFleetRowMeta(base, context);
    expect(parts.map((part) => part.kind)).toEqual(["project", "elapsed"]);
  });

  it("leaves out the reason for a running delivery, and shows its slot wait instead when it has one", () => {
    const running = { ...base, stage: "Author" };
    expect(texts(factoryFleetRowMeta(running, context))).toEqual(["Alpha", "Author", "2h"]);
    expect(
      factoryFleetRowMeta(
        { ...running, capacityNote: "Waiting for a project assistant slot" },
        context,
      ).at(-1),
    ).toEqual({ kind: "reason", text: "Waiting for a project assistant slot" });
  });

  it("adds the server's label after the project only when asked to", () => {
    const row = { ...base, stage: "Author" };
    expect(texts(factoryFleetRowMeta(row, { ...context, environment: "Studio" }))).toEqual([
      "Alpha",
      "Studio",
      "Author",
      "2h",
    ]);
    expect(factoryFleetRowMeta(row, context).some((part) => part.kind === "environment")).toBe(
      false,
    );
  });
});

describe("factoryFleetRowReason", () => {
  it("keeps a reason that names no error class as the server wrote it", () => {
    expect(factoryFleetRowReason("Verify failed twice.", "Verify", m)).toBe("Verify failed twice.");
  });

  it("drops a tag that follows a sentence, and says which stage failed for a tag alone", () => {
    expect(
      factoryFleetRowReason(
        "Factory could not open the pull request (FactoryPullRequestNotOpenedError).",
        "Pull request",
        m,
      ),
    ).toBe("Factory could not open the pull request.");
    expect(factoryFleetRowReason("FactoryPullRequestNotOpenedError", "Pull request", m)).toBe(
      "Pull request failed. Open the item for details.",
    );
    expect(factoryFleetRowReason("Failed: SomeError", undefined, m)).toBe(
      "A step failed. Open the item for details.",
    );
  });
});

describe("factoryFleetRowPresentation", () => {
  const presentation = { word: "Running", tone: "working" as const, yours: false };
  const stages = [
    { key: "author" as const, label: "Author", state: "current" as const, note: undefined },
  ];

  it("names a running delivery's current stage instead of Running", () => {
    expect(
      factoryFleetRowPresentation({
        presentation,
        deliveryStatus: "running",
        stage: "Author",
        stages,
      }).word,
    ).toBe("Author");
  });

  it("keeps the status word of a delivery waiting for a slot or not running", () => {
    const slot = { word: "Waiting for a slot", tone: "idle" as const, yours: false };
    expect(
      factoryFleetRowPresentation({
        presentation: slot,
        deliveryStatus: "running",
        stage: "Author",
        stages,
      }),
    ).toBe(slot);
    const blocked = { word: "Blocked", tone: "yours" as const, yours: true };
    expect(
      factoryFleetRowPresentation({
        presentation: blocked,
        deliveryStatus: "blocked",
        stage: "Author",
        stages,
      }),
    ).toBe(blocked);
  });
});

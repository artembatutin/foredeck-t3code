import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { describe, expect, it } from "vite-plus/test";

import { m } from "../../i18n/messages";
import { factoryFleetRowMeta, factoryFleetRowTarget } from "./fleetView";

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

  it("lists the project, stage, elapsed time and reason of a blocked delivery", () => {
    const parts = factoryFleetRowMeta(
      {
        stage: "Verify",
        startedAt,
        needsYou: "Verify failed twice with the same failure.",
        capacityNote: undefined,
      },
      context,
    );
    expect(parts).toEqual([
      { kind: "project", text: "Alpha" },
      { kind: "stage", text: "Verify" },
      { kind: "elapsed", text: "2h", startedAt },
      { kind: "reason", text: "Verify failed twice with the same failure." },
    ]);
  });

  it("says a pull request waiting for its owner in the line its item's card shows", () => {
    const parts = factoryFleetRowMeta(
      {
        stage: undefined,
        startedAt,
        needsYou: undefined,
        capacityNote: undefined,
        pullRequestLine: "PR #7 · verify passed · review: no findings",
      },
      context,
    );
    expect(parts.at(-1)).toEqual({
      kind: "reason",
      text: "PR #7 · verify passed · review: no findings",
    });
  });

  it("leaves out the stage before the first stage starts", () => {
    const parts = factoryFleetRowMeta(
      { stage: undefined, startedAt, needsYou: undefined, capacityNote: undefined },
      context,
    );
    expect(parts.map((part) => part.kind)).toEqual(["project", "elapsed"]);
  });

  it("leaves out the reason for a running delivery, and shows its slot wait instead when it has one", () => {
    const running = { stage: "Author", startedAt, needsYou: undefined, capacityNote: undefined };
    expect(texts(factoryFleetRowMeta(running, context))).toEqual(["Alpha", "Author", "2h"]);
    expect(
      factoryFleetRowMeta(
        { ...running, capacityNote: "Waiting for a project assistant slot" },
        context,
      ).at(-1),
    ).toEqual({ kind: "reason", text: "Waiting for a project assistant slot" });
  });

  it("adds the server's label after the project only when asked to", () => {
    const row = { stage: "Author", startedAt, needsYou: undefined, capacityNote: undefined };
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

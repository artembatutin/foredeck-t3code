import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { newTaskFlowKey } from "../threads/new-task-flow-state";
import {
  addProjectCreateRowState,
  chooserDraftKey,
  resolveAddProjectEnvironment,
} from "./AddProjectScreen.logic";

const ENVIRONMENT_A = EnvironmentId.make("environment-a");
const ENVIRONMENT_B = EnvironmentId.make("environment-b");

function environment(environmentId: EnvironmentId, connectionState: EnvironmentConnectionPhase) {
  return { environmentId, connectionState };
}

describe("resolveAddProjectEnvironment", () => {
  it("does not redirect an explicit unavailable environment to another environment", () => {
    expect(
      resolveAddProjectEnvironment(
        [environment(ENVIRONMENT_A, "offline"), environment(ENVIRONMENT_B, "connected")],
        ENVIRONMENT_A,
      ),
    ).toBeNull();
  });
});

describe("chooserDraftKey", () => {
  const home = { key: "home", name: "Home" };
  const draftRoute = { key: "thread", name: "Thread", params: { draft: { requestId: "r1" } } };
  const chooser = { key: "chooser", name: "NewTaskProject" };
  const addProject = [
    { key: "add", name: "AddProject" },
    { key: "local", name: "AddProjectLocal" },
  ];
  const flowDraftKeys = new Map([[newTaskFlowKey(draftRoute), "new-task:typed"]]);
  const readFlowDraftKey = (flowKey: string) => flowDraftKeys.get(flowKey) ?? null;

  it("picks the added project for the draft whose chooser opened Add project", () => {
    expect(chooserDraftKey([home, draftRoute, chooser, ...addProject], readFlowDraftKey)).toBe(
      "new-task:typed",
    );
    const savedChooser = { ...chooser, params: { draftId: "new-task:saved" } };
    expect(chooserDraftKey([home, savedChooser, ...addProject], readFlowDraftKey)).toBe(
      "new-task:saved",
    );
  });

  it("picks no draft when Add project opened outside the chooser", () => {
    expect(chooserDraftKey([home, draftRoute, ...addProject], readFlowDraftKey)).toBeNull();
  });
});

describe("addProjectCreateRowState", () => {
  const cannotAddSubtitle = "This connection cannot add projects.";
  const rows = [
    { row: "New project", subtitle: "Start a new Git repository from a name" },
    { row: "Local folder", subtitle: "Browse a folder on disk" },
  ];

  it.each(rows)("disables $row with the reason once the host has refused", (row) => {
    expect(
      addProjectCreateRowState({
        connected: true,
        mayCreate: false,
        refused: true,
        subtitle: row.subtitle,
        cannotAddSubtitle,
      }),
    ).toEqual({ enabled: false, subtitle: cannotAddSubtitle });
  });

  it.each(rows)("disables $row with its own subtitle while the permission is not known", (row) => {
    expect(
      addProjectCreateRowState({
        connected: true,
        mayCreate: false,
        refused: false,
        subtitle: row.subtitle,
        cannotAddSubtitle,
      }),
    ).toEqual({ enabled: false, subtitle: row.subtitle });
  });

  it.each(rows)("offers $row with its own subtitle when the connection may add projects", (row) => {
    expect(
      addProjectCreateRowState({
        connected: true,
        mayCreate: true,
        refused: false,
        subtitle: row.subtitle,
        cannotAddSubtitle,
      }),
    ).toEqual({ enabled: true, subtitle: row.subtitle });
  });

  it.each(rows)("disables $row with its own subtitle on a disconnected environment", (row) => {
    expect(
      addProjectCreateRowState({
        connected: false,
        mayCreate: false,
        refused: false,
        subtitle: row.subtitle,
        cannotAddSubtitle,
      }),
    ).toEqual({ enabled: false, subtitle: row.subtitle });
  });

  it.each(rows)("disables $row on a disconnected environment that allowed it", (row) => {
    expect(
      addProjectCreateRowState({
        connected: false,
        mayCreate: true,
        refused: false,
        subtitle: row.subtitle,
        cannotAddSubtitle,
      }).enabled,
    ).toBe(false);
  });
});

import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { newTaskFlowKey } from "../threads/new-task-flow-state";
import {
  addProjectCloneRowState,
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

describe("addProjectCloneRowState", () => {
  const cannotCloneSubtitle = "This connection cannot clone projects.";
  const subtitle = "github.com/owner/repo";
  const granted = {
    connected: true,
    mayWriteSourceControl: true,
    mayCreate: true,
    sourceControlRefused: false,
    createRefused: false,
    sourceReady: true,
    checking: false,
    subtitle,
    checkingSubtitle: "Checking…",
    cannotCloneSubtitle,
  };

  it("offers the row with its own subtitle when connected and both scopes are granted", () => {
    expect(addProjectCloneRowState(granted)).toEqual({ ready: true, subtitle });
  });

  it("disables the row with its own subtitle on an offline environment", () => {
    expect(
      addProjectCloneRowState({
        ...granted,
        connected: false,
        mayWriteSourceControl: false,
        mayCreate: false,
      }),
    ).toEqual({ ready: false, subtitle });
  });

  it("disables the row without the refusal while the host has not answered", () => {
    expect(
      addProjectCloneRowState({ ...granted, mayWriteSourceControl: false, mayCreate: false }),
    ).toEqual({ ready: false, subtitle });
  });

  it("keeps a provider readiness hint while the host has not answered", () => {
    const hint = "Sign in to GitHub on the host";
    expect(
      addProjectCloneRowState({
        ...granted,
        mayWriteSourceControl: false,
        mayCreate: false,
        sourceReady: false,
        subtitle: hint,
      }),
    ).toEqual({ ready: false, subtitle: hint });
  });

  it.each([
    {
      scope: "source control write",
      refusal: { mayWriteSourceControl: false, sourceControlRefused: true },
    },
    { scope: "project creation", refusal: { mayCreate: false, createRefused: true } },
  ])("disables the row with the refusal once the host refused $scope", ({ refusal }) => {
    expect(addProjectCloneRowState({ ...granted, ...refusal })).toEqual({
      ready: false,
      subtitle: cannotCloneSubtitle,
    });
  });

  it("disables a source that is not ready on its own", () => {
    expect(addProjectCloneRowState({ ...granted, sourceReady: false }).ready).toBe(false);
  });

  describe("while the provider status is being checked", () => {
    const hint = "Provider status unavailable. Open Source Control settings and rescan.";
    const notReady = { ...granted, sourceReady: false, subtitle: hint };

    it("says it is checking a source that is not ready yet, and keeps it disabled", () => {
      expect(addProjectCloneRowState({ ...notReady, checking: true })).toEqual({
        ready: false,
        subtitle: "Checking…",
      });
    });

    it("shows the passed subtitle once the check has ended", () => {
      expect(addProjectCloneRowState({ ...notReady, checking: false })).toEqual({
        ready: false,
        subtitle: hint,
      });
    });

    it.each([
      { scope: "source control write", refusal: { sourceControlRefused: true } },
      { scope: "project creation", refusal: { createRefused: true } },
    ])("still says the connection cannot clone once the host refused $scope", ({ refusal }) => {
      expect(addProjectCloneRowState({ ...notReady, ...refusal, checking: true })).toEqual({
        ready: false,
        subtitle: cannotCloneSubtitle,
      });
    });

    it("shows the passed subtitle of a source that is ready", () => {
      expect(addProjectCloneRowState({ ...granted, checking: true })).toEqual({
        ready: true,
        subtitle,
      });
    });
  });
});

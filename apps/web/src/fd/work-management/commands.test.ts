import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type ServerConfig } from "@t3tools/contracts/server";
import { WORK_MANAGEMENT_CAPABILITY } from "@t3tools/contracts/fd/work-management";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("./LinkWorkItemDialog", () => ({ openLinkWorkItemDialog: () => undefined }));

import { workPaletteActions } from "./commands";

const environmentId = EnvironmentId.make("env-a");
const config = (workManagement?: typeof WORK_MANAGEMENT_CAPABILITY) =>
  ({
    environment: { capabilities: workManagement === undefined ? {} : { workManagement } },
  }) as unknown as Pick<ServerConfig, "environment">;

const actions = (serverConfig: Pick<ServerConfig, "environment">, newWorkItem = async () => {}) =>
  workPaletteActions({
    environments: [{ environmentId, serverConfig }],
    activeThread: null,
    openWork: async () => {},
    newWorkItem,
  });

describe("workPaletteActions", () => {
  it("offers New work item beside Open work where an environment offers Work", () => {
    expect(actions(config(WORK_MANAGEMENT_CAPABILITY)).map((action) => action.title)).toEqual([
      "Open Work",
      "New work item",
    ]);
  });

  it("offers neither where no environment offers Work", () => {
    expect(actions(config())).toEqual([]);
  });

  it("runs the New work item callback", async () => {
    const newWorkItem = vi.fn(async () => {});
    const created = actions(config(WORK_MANAGEMENT_CAPABILITY), newWorkItem).find(
      (action) => action.value === "action:new-work-item",
    );
    await created?.run();
    expect(newWorkItem).toHaveBeenCalledTimes(1);
  });
});

import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type ServerConfig } from "@t3tools/contracts/server";
import { WORK_MANAGEMENT_CAPABILITY } from "@t3tools/contracts/fd/work-management";
import { describe, expect, it, vi } from "vite-plus/test";

import { factoryOpenPaletteAction } from "./palette";

describe("factoryOpenPaletteAction", () => {
  it("offers nothing while no environment advertises Factory", () => {
    expect(factoryOpenPaletteAction({ supported: false, open: async () => {} })).toEqual([]);
  });

  it("opens the Factory view where some environment advertises Factory", async () => {
    let opened = 0;
    const actions = factoryOpenPaletteAction({
      supported: true,
      open: async () => {
        opened += 1;
      },
    });
    expect(actions.map((action) => action.title)).toEqual(["Open Factory"]);
    expect(actions[0]!.shortcutCommand).toBe("factory.open");
    await actions[0]!.run();
    expect(opened).toBe(1);
  });
});

describe("Open Factory beside Open Work", () => {
  it("is named like Open Work in the palette and in keybindings", async () => {
    vi.doMock("../work-management/LinkWorkItemDialog", () => ({
      openLinkWorkItemDialog: () => undefined,
    }));
    const { workPaletteActions } = await import("../work-management");
    const { commandLabel } = await import("../../components/settings/KeybindingsSettings.logic");
    const [factory] = factoryOpenPaletteAction({ supported: true, open: async () => {} });
    const [work] = workPaletteActions({
      environments: [
        {
          environmentId: EnvironmentId.make("env-a"),
          serverConfig: {
            environment: { capabilities: { workManagement: WORK_MANAGEMENT_CAPABILITY } },
          } as unknown as Pick<ServerConfig, "environment">,
        },
      ],
      activeThread: null,
      openWork: async () => {},
      newWorkItem: async () => {},
    });
    expect([work!.title, factory!.title]).toEqual(["Open Work", "Open Factory"]);
    expect([work!.shortcutCommand, factory!.shortcutCommand]).toEqual([
      "work.open",
      "factory.open",
    ]);
    expect([commandLabel("work.open"), commandLabel("factory.open")]).toEqual([
      "Work: Open",
      "Factory: Open",
    ]);
  });
});

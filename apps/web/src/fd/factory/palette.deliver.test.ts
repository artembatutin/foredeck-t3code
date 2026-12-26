import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { FACTORY_AUTOPILOT_LABEL, FACTORY_NEEDS_OWNER_LABEL } from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { describe, expect, it } from "vite-plus/test";

import type { FactoryDeliverInput, FactoryDeliverTarget } from "./deliver";
import { factoryPaletteActions } from "./palette";

const environmentId = EnvironmentId.make("env-a");
const projectId = ProjectId.make("project-a");
const itemRef = {
  sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
  itemId: WorkItemId.make("fd-7k3qa2"),
};
const target: FactoryDeliverTarget = { environmentId, projectId, itemRef };

const destination: Omit<FactoryDeliverInput, "environmentId" | "itemRef"> = {
  supported: true,
  planning: true,
  connected: true,
  startPermitted: true,
  deliveries: [],
  started: [],
};

describe("Deliver in the palette", () => {
  it("is the one deliver action for an open item, and starts it naming no kind", async () => {
    const delivered: Array<ReadonlyArray<unknown>> = [];
    const actions = factoryPaletteActions({
      openItem: { ...target, key: "FD-12" },
      destination,
      deliver: async (...args) => {
        delivered.push(args);
        return null;
      },
      confirm: async () => true,
      report: () => undefined,
    });
    expect(actions.map((action) => action.title)).toEqual(["Deliver work item"]);
    for (const action of actions) await action.run();
    expect(delivered).toEqual([[target]]);
  });

  it("asks first for an item waiting on its owner, and starts nothing when declined", async () => {
    const delivered: Array<FactoryDeliverTarget> = [];
    const asked: Array<string> = [];
    let answer = false;
    const [action] = factoryPaletteActions({
      openItem: {
        ...target,
        key: "FD-12",
        labels: [FACTORY_AUTOPILOT_LABEL, FACTORY_NEEDS_OWNER_LABEL],
      },
      destination,
      deliver: async (started) => {
        delivered.push(started);
        return null;
      },
      confirm: async (question) => {
        asked.push(question);
        return answer;
      },
      report: () => undefined,
    });
    await action!.run();
    expect(asked).toEqual(["This item waits on you. Deliver anyway?"]);
    expect(delivered).toEqual([]);

    answer = true;
    await action!.run();
    expect(delivered).toEqual([target]);
  });

  it("asks nothing for an item that does not wait on its owner", async () => {
    const asked: Array<string> = [];
    const [action] = factoryPaletteActions({
      openItem: { ...target, key: "FD-12", labels: [FACTORY_AUTOPILOT_LABEL] },
      destination,
      deliver: async () => null,
      confirm: async (question) => {
        asked.push(question);
        return false;
      },
      report: () => undefined,
    });
    await action!.run();
    expect(asked).toEqual([]);
  });
});

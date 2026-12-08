import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { describe, expect, it } from "vite-plus/test";

import {
  type FactoryDeliverInput,
  type FactoryDeliverTarget,
  type FactoryDeliveryKind,
} from "./deliver";
import { factoryPaletteActions } from "./palette";

const environmentId = EnvironmentId.make("env-a");
const projectId = ProjectId.make("project-a");
const itemRef = {
  sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
  itemId: WorkItemId.make("fd-7k3qa2"),
};
const target: FactoryDeliverTarget = { environmentId, projectId, itemRef };

const input = (overrides: Partial<FactoryDeliverInput> = {}): FactoryDeliverInput => ({
  environmentId,
  itemRef,
  supported: true,
  planning: true,
  connected: true,
  startPermitted: true,
  deliveries: [],
  started: [],
  ...overrides,
});

describe("Deliver as parent", () => {
  it("is a palette action of its own where the destination plans", async () => {
    const delivered: Array<[FactoryDeliverTarget, FactoryDeliveryKind]> = [];
    const actionsWith = (planning: boolean, kind: "markdown" | "jira" = "markdown") =>
      factoryPaletteActions({
        openItem: { ...target, key: "FD-12", kind },
        destination: { ...input({ planning }) },
        deliver: async (to, kind) => {
          delivered.push([to, kind]);
          return null;
        },
        report: () => undefined,
      });
    expect(actionsWith(false).map((action) => action.title)).toEqual(["Deliver work item"]);
    // The server plans children only in a Markdown source.
    expect(actionsWith(true, "jira").map((action) => action.title)).toEqual(["Deliver work item"]);
    const actions = actionsWith(true);
    expect(actions.map((action) => action.title)).toEqual([
      "Deliver work item",
      "Deliver work item as parent",
    ]);
    for (const action of actions) await action.run();
    expect(delivered).toEqual([
      [target, "single"],
      [target, "parent"],
    ]);
  });
});

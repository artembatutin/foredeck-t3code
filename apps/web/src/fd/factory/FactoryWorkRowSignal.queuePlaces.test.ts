import { workQueuePlaceLabel } from "@t3tools/client-runtime/fd/work-management";
import { FACTORY_AUTOPILOT_LABEL, FACTORY_NEEDS_OWNER_LABEL } from "@t3tools/contracts/fd/factory";
import {
  WorkItemId,
  type WorkItemSummary,
  WorkSourceId,
} from "@t3tools/contracts/fd/work-management";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("../../state/entities", () => ({ useQuietThreadShell: () => null }));
vi.mock("../../state/query", () => ({ useEnvironmentQuery: () => ({ data: undefined }) }));
vi.mock("./FactoryMergePullRequest", () => ({
  FactoryMergeButton: () => null,
  useFactoryMerge: () => ({ offered: false }),
}));
vi.mock("./FactoryStatusBadge", () => ({ FactoryStatusBadge: () => null }));
vi.mock("./hooks", () => ({ useFactoryFleet: () => ({ environments: [], rows: [] }) }));
vi.mock("./itemSection", () => ({ factoryMergeReference: () => null }));
vi.mock("./state", () => ({ factoryEnvironment: {} }));

const { FactoryWorkRowSignal } = await import("./FactoryWorkRowSignal");

const sourceId = WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4");
const item = (key: string, overrides: Partial<WorkItemSummary> = {}): WorkItemSummary => ({
  ref: { sourceId, itemId: WorkItemId.make(key) },
  kind: "markdown",
  key,
  title: `Item ${key}`,
  status: "todo",
  nativeStatus: null,
  blocked: false,
  priority: null,
  labels: [FACTORY_AUTOPILOT_LABEL],
  assignee: null,
  parent: null,
  blockedBy: [],
  url: null,
  updatedAt: null,
  createdAt: "2026-12-01T09:00:00.000Z",
  revision: "r1",
  invalid: null,
  ...overrides,
});

describe("the Work list's Queued places from Factory", () => {
  it("says Waits on you for an item waiting on its owner, and numbers the rest without it", () => {
    const places = FactoryWorkRowSignal.queuePlaces(
      [
        item("fd-first1"),
        item("fd-owner1", {
          priority: "high",
          labels: [FACTORY_AUTOPILOT_LABEL, FACTORY_NEEDS_OWNER_LABEL],
        }),
        item("fd-secnd1"),
      ],
      () => undefined,
    );
    expect(places.map(({ item: shown, place }) => [shown.key, workQueuePlaceLabel(place)])).toEqual(
      [
        ["fd-owner1", "Waits on you"],
        ["fd-first1", "Queued 1st"],
        ["fd-secnd1", "Queued 2nd"],
      ],
    );
  });
});

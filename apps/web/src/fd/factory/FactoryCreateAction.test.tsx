import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  WorkItemId,
  type WorkItemSummary,
  type WorkSource,
  WorkSourceId,
} from "@t3tools/contracts/fd/work-management";
import type { ComponentProps } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { CreateWorkItemAction } from "../work-management";

type CreateWorkItemFinish = Parameters<ComponentProps<CreateWorkItemAction>["children"]>[0];

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  const sourceGT = await (await import("gt-react/testing")).getGT();
  return { ...gt, useGT: () => sourceGT };
});
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => true }));
vi.mock("../../state/environments", () => ({
  useConnectedEnvironmentIds: () => ["env-a"],
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({ data: { pipeline: { start: "manual" } } }),
}));
const toast = vi.hoisted(() => vi.fn());
vi.mock("../work-management", () => ({ useWorkToasts: () => ({ add: toast }) }));
const start = vi.hoisted(() => vi.fn());
const openStartDialog = vi.hoisted(() => vi.fn());
vi.mock("./hooks", () => ({
  useFactoryStart: () => start,
  useRequestFactoryStartDialog: () => openStartDialog,
}));
vi.mock("./state", () => ({
  factoryEnvironment: {
    supported: () => "supported",
    start: { permissionAtom: () => "start" },
    settings: () => "settings",
  },
}));

import { FactoryCreateAction } from "./FactoryCreateAction";

const ref = {
  sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
  itemId: WorkItemId.make("fd-aaaaaa"),
};
const item = { ref, key: "fd-aaaaaa" } as WorkItemSummary;
const source = { capabilities: { fields: ["labels"] } } as unknown as WorkSource;

let views: Array<ReactTestRenderer> = [];
const createAndDeliver = async () => {
  let finish: CreateWorkItemFinish = null;
  await act(async () => {
    views.push(
      create(
        <FactoryCreateAction
          environmentId={EnvironmentId.make("env-a")}
          projectId={ProjectId.make("project-a")}
          source={source}
        >
          {(offered) => {
            finish = offered;
            return null;
          }}
        </FactoryCreateAction>,
      ),
    );
  });
  const offered = finish as CreateWorkItemFinish;
  expect(offered?.label).toBe("Create and deliver");
  await act(async () => offered?.afterCreate?.(item));
};
afterEach(async () => {
  await act(async () => {
    for (const view of views) view.unmount();
  });
  views = [];
  start.mockReset();
  toast.mockReset();
  openStartDialog.mockReset();
});

describe("Create and deliver", () => {
  it("opens the new item's Start dialog without a toast when setup is missing", async () => {
    start.mockResolvedValue({ message: "Set a verify command.", needsSetup: true });
    await createAndDeliver();
    expect(openStartDialog.mock.calls).toEqual([
      [{ environmentId: "env-a", projectId: "project-a", itemRef: ref }],
    ]);
    expect(toast).not.toHaveBeenCalled();
  });

  it("says any other refusal in a toast and opens no dialog", async () => {
    start.mockResolvedValue({ message: "Already delivering.", needsSetup: false });
    await createAndDeliver();
    expect(toast.mock.calls).toEqual([
      [{ type: "error", title: "Could not deliver fd-aaaaaa", description: "Already delivering." }],
    ]);
    expect(openStartDialog).not.toHaveBeenCalled();
  });

  it("does neither when the delivery starts", async () => {
    start.mockResolvedValue(null);
    await createAndDeliver();
    expect(toast).not.toHaveBeenCalled();
    expect(openStartDialog).not.toHaveBeenCalled();
  });
});

import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import * as Atom from "effect/reactivity/Atom";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("../../state/environments", () => ({ useConnectedEnvironmentIds: () => [] }));
vi.mock("../../state/presentation", () => ({
  environmentSummaries: { environmentsAtom: Atom.make([]) },
}));
vi.mock("../../state/query", () => ({ useEnvironmentQuery: () => ({ data: null }) }));
vi.mock("../../state/server", () => ({ environmentServerConfigsAtom: Atom.make(new Map()) }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("../work-management", () => ({
  useReadableWorkEnvironments: () => [],
  useWorkReadable: () => false,
  useWorkToasts: () => ({ add: vi.fn() }),
  workEnvironment: {},
}));
vi.mock("./state", () => ({ factoryEnvironment: {} }));

import { useReportOpenWorkItem, useRequestFactoryStartDialog } from "./hooks";

const environmentId = EnvironmentId.make("env-a");
const projectId = ProjectId.make("project-a");
const sourceId = WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4");
const created = { sourceId, itemId: WorkItemId.make("fd-aaaaaa") };
const other = { sourceId, itemId: WorkItemId.make("fd-bbbbbb") };

function Requester({ itemRef }: { itemRef: typeof created }) {
  const request = useRequestFactoryStartDialog();
  return <button onClick={() => request({ environmentId, projectId, itemRef })} />;
}
function Detail({ itemRef, openStart }: { itemRef: typeof created; openStart: () => void }) {
  useReportOpenWorkItem({ environmentId, projectId, itemRef, key: itemRef.itemId, openStart });
  return null;
}

let views: Array<ReactTestRenderer> = [];
const mount = async (element: React.ReactElement) => {
  await act(async () => {
    views.push(create(element));
  });
};
const requestStart = async (itemRef: typeof created) => {
  await mount(<Requester itemRef={itemRef} />);
  await act(async () => views.at(-1)?.root.findByType("button").props.onClick());
};
afterEach(async () => {
  await act(async () => {
    for (const view of views) view.unmount();
  });
  views = [];
});

describe("a Start dialog requested for a created item", () => {
  it("opens once on the item's detail already shown", async () => {
    const openStart = vi.fn();
    await mount(<Detail itemRef={created} openStart={openStart} />);
    await requestStart(created);
    expect(openStart).toHaveBeenCalledTimes(1);
    // The request is taken: another detail of the item does not open it again.
    const again = vi.fn();
    await mount(<Detail itemRef={created} openStart={again} />);
    expect(again).not.toHaveBeenCalled();
  });

  it("opens on the item's detail once it mounts after the request", async () => {
    await requestStart(created);
    const openStart = vi.fn();
    await mount(<Detail itemRef={created} openStart={openStart} />);
    expect(openStart).toHaveBeenCalledTimes(1);
  });

  it("leaves another item's detail alone", async () => {
    const openStart = vi.fn();
    await mount(<Detail itemRef={other} openStart={openStart} />);
    await requestStart(created);
    expect(openStart).not.toHaveBeenCalled();
    // Drain the pending request so the shared atom is clear for later tests.
    const drain = vi.fn();
    await mount(<Detail itemRef={created} openStart={drain} />);
    expect(drain).toHaveBeenCalledTimes(1);
  });
});

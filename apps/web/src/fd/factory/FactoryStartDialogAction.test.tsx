import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { FACTORY_AUTOPILOT_LABEL, FACTORY_NEEDS_OWNER_LABEL } from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import type { ReactNode } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  const sourceGT = await (await import("gt-react/testing")).getGT();
  const passthrough = ({ children }: { children?: unknown }) => children ?? null;
  return { ...gt, useGT: () => sourceGT, useMessages: () => gt.mSource, T: passthrough };
});
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: unknown) => (atom === "providers" ? [] : true),
}));
vi.mock("../../components/ui/button", () => ({
  Button: (props: { children?: ReactNode; onClick?: () => void }) => <button {...props} />,
}));
vi.mock("../../components/ui/spinner", () => ({ Spinner: () => null }));
vi.mock("../../state/entities", () => ({
  useProjects: () => [],
  useServerConfigs: () => new Map(),
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({ data: null, refresh: () => undefined }),
}));
vi.mock("../../state/server", () => ({ providersIgnoringCheckedAtAtom: () => "providers" }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("../work-management", () => ({ useOpenProjectSettings: () => vi.fn() }));
vi.mock("./FactorySettings", () => ({
  CommandEditor: () => null,
  CommandRule: () => null,
  RoleEditor: () => null,
}));
const start = vi.hoisted(() => vi.fn(async (..._args: ReadonlyArray<unknown>) => null));
vi.mock("./hooks", () => ({
  useFactoryDeliverState: () => ({
    destination: {
      supported: true,
      planning: true,
      connected: true,
      startPermitted: true,
      deliveries: [],
      started: [],
    },
  }),
  useFactorySetupRefusal: () => null,
  useFactorySetupStart: () => vi.fn(),
  useFactoryStart: () => start,
}));
vi.mock("./settingsSection", () => ({ factoryFieldProposals: () => [] }));
vi.mock("./state", () => ({
  factoryEnvironment: {
    settings: () => "settings",
    setSettings: { permissionAtom: () => "write" },
    discoverCommands: { permissionAtom: () => "discover" },
  },
}));

const confirm = vi.hoisted(() => vi.fn(async (_question: string) => true));
vi.mock("../../localApi", () => ({ readLocalApi: () => ({ dialogs: { confirm } }) }));

import { FactoryStartDialogAction } from "./FactoryStartDialogAction";

const ref = {
  sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
  itemId: WorkItemId.make("fd-aaaaaa"),
};

let views: Array<ReactTestRenderer> = [];
const render = async (kind: "markdown" | "jira", labels?: ReadonlyArray<string>) => {
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(
      <FactoryStartDialogAction
        environmentId={EnvironmentId.make("env-a")}
        projectId={ProjectId.make("project-a")}
        item={{ ref, kind, ...(labels === undefined ? {} : { labels }) }}
        disabled={false}
        run={async (action) => void (await action())}
      >
        {(path) =>
          path === null ? null : (
            <>
              {path.fields}
              {path.primary}
            </>
          )
        }
      </FactoryStartDialogAction>,
    );
  });
  views.push(view);
  return view;
};
afterEach(async () => {
  await act(async () => {
    for (const view of views) view.unmount();
  });
  views = [];
  start.mockClear();
  confirm.mockClear();
});

describe("Factory's Deliver in the Start dialog", () => {
  it.each(["markdown", "jira"] as const)(
    "offers Deliver alone for a %s item, with no parent choice",
    async (kind) => {
      const view = await render(kind);
      expect(view.root.findAllByType("button")).toHaveLength(1);
      expect(view.root.findAllByProps({ type: "checkbox" })).toEqual([]);
      expect(JSON.stringify(view.toJSON())).not.toMatch(/parent|child items/i);
    },
  );

  it("starts the item on its own, naming no kind", async () => {
    const view = await render("markdown");
    await act(async () => view.root.findByType("button").props.onClick());
    expect(start.mock.calls).toEqual([
      [{ environmentId: "env-a", projectId: "project-a", itemRef: ref }],
    ]);
  });

  it("asks first for an item waiting on its owner, and starts nothing when declined", async () => {
    const view = await render("markdown", [FACTORY_AUTOPILOT_LABEL, FACTORY_NEEDS_OWNER_LABEL]);
    confirm.mockResolvedValueOnce(false);
    await act(async () => view.root.findByType("button").props.onClick());
    expect(confirm.mock.calls).toEqual([["This item waits on you. Deliver anyway?"]]);
    expect(start).not.toHaveBeenCalled();

    await act(async () => view.root.findByType("button").props.onClick());
    expect(start.mock.calls).toEqual([
      [{ environmentId: "env-a", projectId: "project-a", itemRef: ref }],
    ]);
  });

  it("asks nothing for an item that does not wait on its owner", async () => {
    const view = await render("markdown", [FACTORY_AUTOPILOT_LABEL]);
    await act(async () => view.root.findByType("button").props.onClick());
    expect(confirm).not.toHaveBeenCalled();
    expect(start).toHaveBeenCalledTimes(1);
  });
});

import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import type { ReactNode } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  const sourceGT = await (await import("gt-react/testing")).getGT();
  const passthrough = ({ children }: { children?: unknown }) => children ?? null;
  return { ...gt, useGT: () => sourceGT, useMessages: () => gt.mFallback, T: passthrough };
});
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: unknown) => (atom === "providers" ? [] : true),
}));
vi.mock("../../components/ui/button", () => ({ Button: () => null }));
vi.mock("../../components/ui/checkbox", () => ({ Checkbox: () => null }));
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
  useFactoryStart: () => vi.fn(),
}));
vi.mock("./settingsSection", () => ({ factoryFieldProposals: () => [] }));
vi.mock("./state", () => ({
  factoryEnvironment: {
    settings: () => "settings",
    setSettings: { permissionAtom: () => "write" },
    discoverCommands: { permissionAtom: () => "discover" },
  },
}));

import { FactoryStartDialogAction } from "./FactoryStartDialogAction";

const ref = {
  sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
  itemId: WorkItemId.make("fd-aaaaaa"),
};

let views: Array<ReactTestRenderer> = [];
const render = async (kind: "markdown" | "jira") => {
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(
      <FactoryStartDialogAction
        environmentId={EnvironmentId.make("env-a")}
        projectId={ProjectId.make("project-a")}
        item={{ ref, kind }}
        disabled={false}
        run={async () => undefined}
      >
        {(path) => (path === null ? null : (path.fields as ReactNode))}
      </FactoryStartDialogAction>,
    );
  });
  views.push(view);
  return view;
};
const offersParent = (view: ReactTestRenderer) =>
  view.root.findAll((node) => node.children.includes("Plan child items first (deliver as parent)"))
    .length > 0;

afterEach(async () => {
  await act(async () => {
    for (const view of views) view.unmount();
  });
  views = [];
});

describe("Deliver's Plan child items first", () => {
  it("is offered for an item of a Markdown source", async () => {
    expect(offersParent(await render("markdown"))).toBe(true);
  });

  it("is absent for a Jira item, which the server cannot plan children in", async () => {
    expect(offersParent(await render("jira"))).toBe(false);
  });
});

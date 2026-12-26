/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  type FactoryDelivery,
  FactoryDeliveryId,
  type FactoryDeliveryRepository,
} from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

// Native views as browser elements; a text keeps how many lines it may take.
vi.mock("react-native", () => ({
  Alert: { alert: vi.fn() },
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Pressable: ({
    children,
    accessibilityLabel,
  }: {
    children?: ReactNode;
    accessibilityLabel?: string;
  }) => <div aria-label={accessibilityLabel}>{children}</div>,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children, numberOfLines }: { children?: ReactNode; numberOfLines?: number }) => (
    <span data-lines={numberOfLines}>{children}</span>
  ),
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/Button", () => ({ Button: () => null }));
vi.mock("../../components/ui/ErrorBanner", () => ({ ErrorBanner: () => null }));
vi.mock("../../components/ui/Menu", () => ({
  Menu: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));
vi.mock("../../features/layout/useOpenWorkspaceDetail", () => ({
  useOpenWorkspaceDetail: () => () => undefined,
}));
vi.mock("../../lib/openExternalUrl", () => ({ tryOpenExternalUrl: vi.fn() }));
vi.mock("../../state/entities", () => ({
  useQuietThreadShell: () => null,
  useServerConfigs: () => new Map(),
}));
vi.mock("../../state/server", () => ({
  serverEnvironment: { providersValueAtom: () => "providers" },
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: unknown) => (atom === "providers" ? [] : true),
}));
vi.mock("./state", () => {
  const command = { permissionAtom: () => "permission" };
  return {
    factoryEnvironment: {
      stop: command,
      resume: command,
      cancel: command,
      rejectPlan: command,
      runOnModel: command,
    },
  };
});
vi.mock("./FactoryStageStrip", () => ({ FactoryStageMarks: () => null }));
vi.mock("./useFactoryMerge", () => ({
  useFactoryMerge: () => ({ offered: false, merging: false, error: null, confirm: () => {} }),
}));
vi.mock("gt-react-native", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react-native")>();
  // The testing entry renders the English source with no provider and no React.
  const sourceGT = await gt.getGT();
  return { ...gt, useGT: () => sourceGT, useMessages: () => gt.mSource };
});

import { FactoryFleetRow } from "./FactoryFleetRow";
import { mobileFleetRows } from "./fleetList";

const environmentId = EnvironmentId.make("env-a");
const sourceId = WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4");
const pullRequest = (name: string, number: number, outcome?: "merged") => ({
  number,
  url: `https://github.com/acme/${name}/pull/${number}`,
  ...(outcome === undefined ? {} : { outcome }),
});
const repository = (
  path: string,
  pr: ReturnType<typeof pullRequest>,
): FactoryDeliveryRepository => ({
  path,
  name: path,
  submodule: false,
  baseBranch: "main",
  changed: true,
  pullRequest: pr,
});
const delivery = (overrides: Partial<FactoryDelivery>): FactoryDelivery => ({
  deliveryId: FactoryDeliveryId.make("d1"),
  projectId: ProjectId.make("project-a"),
  itemRef: { sourceId, itemId: WorkItemId.make("item-1") },
  childIds: [],
  status: "pr_open",
  rounds: { fix: 0, review: 0 },
  threads: {},
  receipts: [],
  reviews: [],
  stageRuns: [],
  createdAt: "2026-12-16T09:00:00.000Z",
  updatedAt: "2026-12-16T09:00:00.000Z",
  ...overrides,
});

let root: Root;
let container: HTMLElement;

const render = (shown: FactoryDelivery) => {
  const [row] = mobileFleetRows([{ environmentId, supported: true, deliveries: [shown] }], {
    projects: [],
    environments: [],
  });
  act(() => root.render(<FactoryFleetRow row={row!} connected onOpen={() => {}} />));
};
const lines = () =>
  [...container.querySelectorAll("span")]
    .filter((span) => span.parentElement?.tagName !== "SPAN")
    .map((span) => [span.textContent, span.dataset.lines ?? null]);

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("a Factory list row of a delivery across several repositories", () => {
  it("carries the shared summary of its pull requests on one line at any text size", () => {
    // Half merged: shared merged, then api did not, so web was not tried.
    render(
      delivery({
        status: "blocked",
        blockReason: "effect_failed",
        pullRequest: pullRequest("api", 2),
        repositories: [
          repository("web", pullRequest("web", 3)),
          repository("api", pullRequest("api", 2)),
          repository("shared", pullRequest("shared", 1, "merged")),
        ],
      }),
    );
    expect(lines()).toContainEqual(["api, web open · 1 of 3 merged", "1"]);
    expect(container.querySelector("[aria-label]")?.getAttribute("aria-label")).toContain(
      "api, web open · 1 of 3 merged",
    );
  });

  it("keeps the summary to one line once its pull requests wait for their owner", () => {
    // Ready for review: the row's own line is the summary, so it is not drawn a second time.
    render(
      delivery({
        status: "pr_open",
        proceeding: false,
        pullRequest: pullRequest("api", 2),
        repositories: [
          repository("web", pullRequest("web", 3)),
          repository("api", pullRequest("api", 2)),
        ],
      }),
    );
    const summary = lines().filter(([text]) => text === "api, web open · 0 of 2 merged");
    expect(summary).toEqual([["api, web open · 0 of 2 merged", "1"]]);
  });

  it("draws a delivery of one repository as before", () => {
    render(delivery({ pullRequest: pullRequest("app", 4) }));
    // After the project, stage and elapsed line: its status, item, next action and pull request.
    expect(lines().slice(1)).toEqual([
      ["PR open", null],
      ["item-1", "2"],
      ["Ready for your review", "1"],
      ["PR #4", "2"],
    ]);
  });
});

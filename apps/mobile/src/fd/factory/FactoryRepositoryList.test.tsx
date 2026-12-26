/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { factoryDeliveryView } from "@t3tools/client-runtime/fd/factory";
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

const openUrl = vi.hoisted(() => vi.fn(async (_url: string, _target?: string) => true));

// Native views as the browser elements a press and a screen reader act on.
vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
type RowProps = { label: string; description?: string; detail?: string };
const rowText = ({ label, description, detail }: RowProps) =>
  [label, description, detail].filter(Boolean).join(", ");
vi.mock("../../components/ui/ListRow", () => ({
  ListRow: (props: RowProps & { onPress: () => void }) => (
    <button aria-label={rowText(props)} onClick={props.onPress} />
  ),
}));
vi.mock("../../components/ui/ListRowLayout", () => ({
  ListRowLayout: (props: RowProps) => <p aria-label={rowText(props)} />,
}));
vi.mock("../../components/ui/ListSection", () => ({
  ListSection: ({ title, children }: { title?: string; children: ReactNode }) => (
    <section aria-label={title}>{children}</section>
  ),
}));
vi.mock("../../lib/openExternalUrl", () => ({ tryOpenExternalUrl: openUrl }));
vi.mock("gt-react-native", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react-native")>();
  // The testing entry renders the English source with no provider and no React.
  const sourceGT = await gt.getGT();
  return { ...gt, useGT: () => sourceGT, useMessages: () => gt.mSource };
});

import { FactoryRepositoryList } from "./FactoryRepositoryList";

const itemRef = {
  sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
  itemId: WorkItemId.make("fd-7k3qa2"),
};
const pr = (name: string, number: number, outcome?: "merged") => ({
  number,
  url: `https://github.com/acme/${name}/pull/${number}`,
  ...(outcome === undefined ? {} : { outcome }),
});
const repository = (
  path: string,
  pullRequest?: ReturnType<typeof pr>,
): FactoryDeliveryRepository => ({
  path,
  name: path,
  submodule: false,
  baseBranch: "main",
  changed: true,
  ...(pullRequest === undefined ? {} : { pullRequest }),
});
const delivery = (overrides: Partial<FactoryDelivery>): FactoryDelivery => ({
  deliveryId: FactoryDeliveryId.make("d1"),
  projectId: ProjectId.make("p1"),
  itemRef,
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
const ORDER = ["shared", "api"];

let root: Root;
let container: HTMLElement;

/** Draws the list as the item's Factory section does, from the shared delivery view. */
const render = (shown: FactoryDelivery) => {
  const view = factoryDeliveryView({
    environmentId: EnvironmentId.make("env-1"),
    itemRef,
    supported: true,
    connected: true,
    deliveries: [shown],
    permitted: { stop: true, resume: true, cancel: true },
    repositoryMergeOrder: ORDER,
  });
  act(() => root.render(<FactoryRepositoryList delivery={shown} rows={view!.repositories} />));
};
const rows = () =>
  [...container.querySelectorAll("button, p")].map((row) => row.getAttribute("aria-label"));

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  openUrl.mockClear();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("the pull requests in the item's Factory section", () => {
  it("lists each changed repository in merge order with its state, each opening its pull request", async () => {
    render(
      delivery({
        pullRequest: pr("api", 2),
        repositories: [
          repository("web", pr("web", 3)),
          repository("docs"),
          repository("api", pr("api", 2)),
          repository("shared", pr("shared", 1, "merged")),
        ],
      }),
    );
    expect(container.querySelector("section")?.getAttribute("aria-label")).toBe("Pull requests");
    expect(rows()).toEqual([
      "shared, #1, Merged",
      "api, #2, Open",
      "docs, Not opened yet",
      "web, #3, Open",
    ]);
    await act(async () =>
      container.querySelector<HTMLButtonElement>('button[aria-label="web, #3, Open"]')?.click(),
    );
    expect(openUrl).toHaveBeenCalledWith("https://github.com/acme/web/pull/3", "pull-request");
  });

  it("says which merged, which did not and which were not tried once a merge stopped part way", () => {
    render(
      delivery({
        status: "blocked",
        blockReason: "effect_failed",
        needsYou:
          "Factory could not merge the pull request: #2 in repository api was not merged: required checks have not passed. Merged: #1 in repository shared. Not tried: #3 in repository web.",
        pullRequest: pr("api", 2),
        repositories: [
          repository("web", pr("web", 3)),
          repository("api", pr("api", 2)),
          repository("shared", pr("shared", 1, "merged")),
        ],
      }),
    );
    expect(rows()).toEqual(["shared, #1, Merged", "api, #2, Did not merge", "web, #3, Not tried"]);
  });

  it("shows nothing for a project of one repository, whose card links its pull request", () => {
    render(delivery({ pullRequest: pr("app", 4) }));
    expect(container.innerHTML).toBe("");
  });
});

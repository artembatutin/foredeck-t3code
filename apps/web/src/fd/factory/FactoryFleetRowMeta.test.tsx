import { factoryFleet, type FactoryFleetRow } from "@t3tools/client-runtime/fd/factory";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { type FactoryDelivery, FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { cloneElement, type ReactElement, type ReactNode } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  // GT's testing entry renders the English source with no provider.
  const sourceGT = await (await import("gt-react/testing")).getGT();
  return { ...gt, useGT: () => sourceGT };
});
// Base UI's tooltip reads `window`; the row's text and the tooltip's are what these tests read.
vi.mock("../../components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children?: ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ render, children }: { render: ReactElement; children?: ReactNode }) =>
    cloneElement(render, {}, children),
  TooltipPopup: ({ children }: { children?: ReactNode }) => <span data-tooltip="">{children}</span>,
}));

import { m } from "../../i18n/messages";
import { FactoryFleetRowMeta } from "./FactoryFleetRowMeta";
import { factoryFleetRowMeta, factoryFleetRowPresentation } from "./fleetView";

const createdAt = "2026-12-10T08:00:00.000Z";
const nowMs = Date.parse("2026-12-11T09:00:00.000Z");

const fleetRow = (overrides: Partial<FactoryDelivery>): FactoryFleetRow => {
  const [row] = factoryFleet([
    {
      environmentId: EnvironmentId.make("env-a"),
      supported: true,
      deliveries: [
        {
          deliveryId: FactoryDeliveryId.make("d-1"),
          projectId: ProjectId.make("project-a"),
          itemRef: {
            sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
            itemId: WorkItemId.make("fd-aaaaaa"),
          },
          childIds: [],
          status: "running",
          rounds: { fix: 0, review: 0 },
          threads: {},
          receipts: [],
          reviews: [],
          stageRuns: [],
          createdAt,
          updatedAt: createdAt,
          ...overrides,
        },
      ],
    },
  ]);
  return row!;
};

const run = (
  stage: FactoryDelivery["stageRuns"][number]["stage"],
  startedAt: string,
  finishedAt?: string,
): FactoryDelivery["stageRuns"][number] => ({
  stage,
  attempt: 1,
  outcome: finishedAt === undefined ? null : "passed",
  startedAt,
  ...(finishedAt === undefined ? {} : { finishedAt }),
});

let renderer: ReactTestRenderer | undefined;
afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
});

const render = (row: FactoryFleetRow) => {
  act(() => {
    renderer = create(
      <FactoryFleetRowMeta
        stages={row.stages}
        parts={factoryFleetRowMeta(row, {
          project: "Alpha",
          environment: undefined,
          nowMs,
          resolve: m,
        })}
        sinceTitle="since"
      />,
    );
  });
  return renderer!;
};

const text = (tree: ReactTestRenderer) =>
  tree.root
    .findAll((node) => typeof node.type === "string")
    .flatMap((node) => node.children.filter((child) => typeof child === "string"))
    .join("");

const marks = (tree: ReactTestRenderer) =>
  tree.root
    .findAll((node) => node.props.role === "listitem")
    .map((item) => [
      item.findByProps({ className: "sr-only" }).children.join(""),
      item.findByProps({ "aria-hidden": true }).props["data-stage-state"],
    ]);

describe("FactoryFleetRowMeta", () => {
  it("draws a delivery at review as Author and Verify done, Review current, the rest to come", () => {
    const row = fleetRow({
      stage: { name: "review", kind: "agent" },
      stageRuns: [
        run("author", "2026-12-11T08:00:00.000Z", "2026-12-11T08:30:00.000Z"),
        run("verify", "2026-12-11T08:30:00.000Z", "2026-12-11T08:40:00.000Z"),
        run("review", "2026-12-11T08:55:00.000Z"),
      ],
    });
    const tree = render(row);
    expect(marks(tree)).toEqual([
      ["Author", "done"],
      ["Verify", "done"],
      ["Review", "current"],
      ["Pull request", "pending"],
      ["Merge", "pending"],
    ]);
    expect(
      tree.root
        .findAll((node) => node.props["aria-current"] === "step")
        .map((node) => node.findByProps({ className: "sr-only" }).children.join("")),
    ).toEqual(["Review"]);
    // The current stage's name and how long it has run, beside the strip.
    const besideStrip = tree.root.findAll(
      (node) =>
        typeof node.type === "string" &&
        node.children.includes("Review") &&
        node.findAll((child) => child.props.role === "list").length === 1,
    );
    expect(besideStrip).toHaveLength(1);
    expect(tree.root.findByType("time").children).toEqual(["5m"]);
    expect(factoryFleetRowPresentation(row).word).toBe("Review");
  });

  it("says why a blocked delivery stopped without the error class the server tagged it with", () => {
    const row = fleetRow({
      status: "blocked",
      stage: { name: "pr", kind: "pr" },
      needsYou: "PullRequestNotOpenedError",
      blockReason: "effect_failed",
      stageRuns: [run("pr", "2026-12-10T08:30:00.000Z", "2026-12-10T08:31:00.000Z")],
    });
    const tree = render(row);
    expect(text(tree)).not.toMatch(/[A-Z][a-zA-Z]+Error/);
    expect(text(tree)).toContain("Pull request failed. Open the item for details.");
  });

  it("keeps the sentence and drops the tag when the server wrote both", () => {
    const row = fleetRow({
      status: "blocked",
      stage: { name: "pr", kind: "pr" },
      needsYou: "Factory could not open the pull request (FactoryPullRequestNotOpenedError).",
      blockReason: "effect_failed",
    });
    const tree = render(row);
    expect(text(tree)).not.toMatch(/[A-Z][a-zA-Z]+Error/);
    expect(text(tree)).toContain("Factory could not open the pull request.");
  });

  it("times a blocked delivery from when it blocked, not from when it started", () => {
    const blockedAt = "2026-12-11T06:00:00.000Z";
    const row = fleetRow({
      status: "blocked",
      stage: { name: "verify", kind: "command" },
      needsYou: "Verify failed twice with the same failure.",
      blockReason: "repeated_failure",
      stageRuns: [run("verify", "2026-12-10T09:00:00.000Z", "2026-12-10T09:05:00.000Z")],
      updatedAt: blockedAt,
    });
    const tree = render(row);
    expect(text(tree)).toContain("blocked 3h");
    expect(tree.root.findByType("time").props.dateTime).toBe(blockedAt);
  });
});

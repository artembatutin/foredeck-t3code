import { RegistryContext } from "@effect/atom-react";
import { factoryFleet, type FactoryFleetRow } from "@t3tools/client-runtime/fd/factory";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { type FactoryDelivery, FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { AtomRegistry } from "effect/reactivity";
import { cloneElement, type ReactElement, type ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

// GT is initialized only in the browser; this resolves its hooks to English like `m()` does.
vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  const sourceGT = await (await import("gt-react/testing")).getGT();
  const passthrough = ({ children }: { children?: unknown }) => children ?? null;
  return { ...gt, useGT: () => sourceGT, useMessages: () => gt.mFallback, T: passthrough };
});
vi.mock("./state", async () => {
  const { Atom } = await import("effect/reactivity");
  const command = (label: string) => ({
    label,
    permissionAtom: () => Atom.make(true).pipe(Atom.keepAlive),
  });
  return {
    factoryEnvironment: {
      resume: command("resume"),
      stop: command("stop"),
      cancel: command("cancel"),
      rejectPlan: command("rejectPlan"),
      runOnModel: command("runOnModel"),
    },
  };
});
vi.mock("../../state/environments", () => ({
  useConnectedEnvironmentIds: () => [EnvironmentId.make("env-a")],
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => () => Promise.resolve({ _tag: "Success", value: undefined }),
}));
vi.mock("../../state/entities", () => ({ useQuietThreadShell: () => null }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => () => undefined }));
vi.mock("~/hooks/useSettings", () => ({ useClientSettings: () => "locale" }));
vi.mock("./FactoryMergePullRequest", () => ({
  useFactoryMerge: () => ({ offered: true, merging: false, confirm: () => {}, dialog: null }),
  FactoryMergeButton: () => <button type="button">Merge</button>,
}));
vi.mock("../../components/ui/button", () => ({
  Button: (props: object) => <button type="button" {...props} />,
}));
vi.mock("../../components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children?: ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ render, children }: { render: ReactElement; children?: ReactNode }) =>
    cloneElement(render, {}, children),
  TooltipPopup: () => null,
}));
vi.mock("../../components/ui/menu", () => {
  const Part = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    Menu: ({ children }: { children?: ReactNode }) => <div data-menu="">{children}</div>,
    MenuPopup: () => null,
    MenuTrigger: ({ render }: { render: ReactElement }) => render,
    MenuItem: Part,
  };
});

import { m } from "../../i18n/messages";
import { FactoryFleetListRow } from "./FactoryFleetListRow";
import { FactoryFleetRowMeta } from "./FactoryFleetRowMeta";
import { FactoryFleetSections } from "./FactoryFleetSections";
import { factoryFleetRowMeta } from "./fleetView";

const nowMs = Date.parse("2026-12-11T09:00:00.000Z");

const fleetRow = (key: string, overrides: Partial<FactoryDelivery>): FactoryFleetRow => {
  const [row] = factoryFleet([
    {
      environmentId: EnvironmentId.make("env-a"),
      supported: true,
      deliveries: [
        {
          deliveryId: FactoryDeliveryId.make(key),
          projectId: ProjectId.make("project-a"),
          itemRef: {
            sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
            itemId: WorkItemId.make(`fd-${key}`),
          },
          childIds: [],
          status: "running",
          rounds: { fix: 0, review: 0 },
          threads: {},
          receipts: [],
          reviews: [],
          stageRuns: [],
          createdAt: "2026-12-10T08:00:00.000Z",
          updatedAt: "2026-12-10T08:00:00.000Z",
          ...overrides,
        },
      ],
    },
  ]);
  return row!;
};

const blocked = fleetRow("aaaaaa", {
  status: "blocked",
  stage: { name: "verify", kind: "command" },
  needsYou: "Verify failed twice with the same failure.",
  blockReason: "repeated_failure",
  stageRuns: [
    {
      stage: "verify",
      attempt: 1,
      outcome: "failed",
      startedAt: "2026-12-10T09:00:00.000Z",
      finishedAt: "2026-12-10T09:05:00.000Z",
    },
  ],
  updatedAt: "2026-12-11T06:00:00.000Z",
});
const readyToMerge = {
  ...fleetRow("bbbbbb", { stage: { name: "pr", kind: "pr" } }),
  action: "merge",
  presentation: { word: "Ready to merge", tone: "yours", yours: true },
} as FactoryFleetRow;

let renderer: ReactTestRenderer | undefined;

afterEach(async () => {
  await act(() => renderer?.unmount());
  renderer = undefined;
});

async function mountSections(needsYou: ReadonlyArray<FactoryFleetRow>) {
  await act(() => {
    renderer = create(
      <RegistryContext.Provider value={AtomRegistry.make()}>
        <FactoryFleetSections
          groups={{ needsYou, running: [] }}
          renderRow={(row, section) => (
            <FactoryFleetListRow
              row={row}
              section={section}
              glyph={null}
              reference={row.itemKey}
              title={row.title}
              meta={
                <FactoryFleetRowMeta
                  stages={row.stages}
                  parts={factoryFleetRowMeta(row, {
                    project: "Alpha",
                    environment: undefined,
                    nowMs,
                    resolve: m,
                  })}
                  sinceTitle="since"
                />
              }
              onOpen={() => undefined}
            />
          )}
        />
      </RegistryContext.Provider>,
    );
  });
  if (renderer === undefined) throw new Error("Not mounted.");
  return renderer.root;
}

const textOf = (node: ReactTestInstance): string =>
  node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");
const rows = (root: ReactTestInstance) =>
  root.findAll((node) => node.type === "div" && node.props.role === "listitem");
const asideOf = (row: ReactTestInstance) =>
  row.find((node) => node.type === "div" && node.props["data-fd-row-aside"] === "");
const part = (aside: ReactTestInstance, name: string) =>
  aside.find((node) => node.props["data-fd-row-aside-part"] === name);

describe("a fleet row under Needs you", () => {
  it("shows no Blocked badge and says blocked once, in its meta", async () => {
    const root = await mountSections([blocked, readyToMerge]);
    const [row, mergeRow] = rows(root);
    // A badge the heading does not say stays.
    expect(textOf(mergeRow!)).toContain("Ready to merge");
    expect(textOf(row!)).not.toContain("Blocked");
    expect(textOf(row!).match(/blocked/gi)).toEqual(["blocked"]);
    expect(textOf(row!)).toContain("blocked 3h");
  });

  it("keeps the status and the move together in one column beside the row, the menu last", async () => {
    const root = await mountSections([blocked, readyToMerge]);
    const [resumeRow, mergeRow] = rows(root);
    for (const [row, move, status] of [
      [resumeRow!, "Resume", ""],
      [mergeRow!, "Merge", "Ready to merge"],
    ] as const) {
      const aside = asideOf(row);
      // Outside the row's button, since a button cannot hold another.
      const rowButton = row.find(
        (node) =>
          node.type === "button" &&
          typeof node.props.className === "string" &&
          node.props.className.includes("@container/fd-row"),
      );
      expect(rowButton.findAll((node) => node === aside)).toHaveLength(0);
      expect(
        aside.children.map((child) =>
          typeof child === "string" ? child : child.props["data-fd-row-aside-part"],
        ),
      ).toEqual(["status", "move", "menu"]);
      expect(textOf(part(aside, "status"))).toBe(status);
      expect(textOf(part(aside, "move"))).toBe(move);
      expect(part(aside, "menu").findAll((node) => node.props["data-menu"] === "")).toHaveLength(1);
    }
  });
});

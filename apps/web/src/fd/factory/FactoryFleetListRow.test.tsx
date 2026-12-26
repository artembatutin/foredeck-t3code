import { RegistryContext } from "@effect/atom-react";
import { factoryFleet, type FactoryFleetRow } from "@t3tools/client-runtime/fd/factory";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type FactoryDelivery, FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { cloneElement, type ReactElement, type ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

// GT is initialized only in the browser; this resolves its hooks to English like `m()` does.
vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  const sourceGT = await (await import("gt-react/testing")).getGT();
  const passthrough = ({ children }: { children?: unknown }) => children ?? null;
  return { ...gt, useGT: () => sourceGT, useMessages: () => gt.mSource, T: passthrough };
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

import { FactoryFleetListRow } from "./FactoryFleetListRow";
import { FactoryFleetSections } from "./FactoryFleetSections";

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
const question = "Which crash reporter should the app use: Sentry or Bugsnag?";
const asksOwner = fleetRow("eeeeee", {
  status: "blocked",
  stage: { name: "author", kind: "agent" },
  blockReason: "owner_decision",
  askingThreadId: ThreadId.make("thread-author"),
  needsYou: [
    "The author needs your decision to go on:",
    `- ${question}`,
    "- Should the privacy declarations name it?",
    "Reply in the author's thread to answer, or comment on the item and Resume.",
  ].join("\n"),
  updatedAt: "2026-12-11T06:00:00.000Z",
});
const pullRequest = { number: 7, url: "https://example.test/pull/7" };
const prOpen = fleetRow("cccccc", {
  status: "pr_open",
  stage: { name: "pr", kind: "pr" },
  proceeding: false,
  pullRequest,
});
const followingThrough = fleetRow("dddddd", {
  stage: { name: "follow_through", kind: "agent" },
  pullRequest,
});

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
          renderRow={(row) => <FactoryFleetListRow row={row} onOpen={() => undefined} />}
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

const phraseOf = (row: ReactTestInstance) =>
  textOf(row.find((node) => node.props["data-row-state-phrase"] === ""));

describe("a fleet row's state", () => {
  it("says what a decision asks, beside Answer", async () => {
    const [row] = rows(await mountSections([asksOwner]));
    expect(phraseOf(row!)).toBe("Asks you");
    expect(textOf(row!.find((node) => node.props["data-row-state-reason"] === ""))).toBe(question);
    expect(textOf(part(asideOf(row!), "move"))).toBe("Answer");
  });

  it("says which stage broke and why, once, beside Resume", async () => {
    const [row] = rows(await mountSections([blocked]));
    expect(phraseOf(row!)).toBe("Verify failed");
    expect(textOf(row!.find((node) => node.props["data-row-state-reason"] === ""))).toBe(
      "twice with the same failure.",
    );
    expect(textOf(part(asideOf(row!), "move"))).toBe("Resume");
  });

  it("marks each step as a dot, in order", async () => {
    const [row] = rows(await mountSections([blocked]));
    const dots = row!.find((node) => node.props["data-stage-dots"] === "");
    expect(
      dots.findAll((node) => node.type === "span" && node.props["data-stage-state"] !== undefined)
        .length,
    ).toBe(blocked.stages.length);
  });
});

describe("a fleet row's pull request", () => {
  it("is linked once, by its number", async () => {
    const root = await mountSections([prOpen, followingThrough]);
    const [waiting, following] = rows(root);
    expect(phraseOf(waiting!)).toBe("Ready to merge");
    for (const row of [waiting!, following!]) {
      expect(
        row.findAll((node) => node.type === "a" && node.props.href === pullRequest.url),
      ).toHaveLength(1);
    }
  });
});

describe("a fleet row's controls", () => {
  it("sit outside the button that opens it, the menu last", async () => {
    const [row] = rows(await mountSections([blocked]));
    const aside = asideOf(row!);
    const opener = row!.find((node) => node.props["data-fd-row-open"] === "");
    expect(opener.findAll((node) => node.type === "button")).toHaveLength(1);
    expect(
      aside.children.map((child) =>
        typeof child === "string" ? child : child.props["data-fd-row-aside-part"],
      ),
    ).toEqual(["move", "menu"]);
    expect(part(aside, "menu").findAll((node) => node.props["data-menu"] === "")).toHaveLength(1);
  });
});

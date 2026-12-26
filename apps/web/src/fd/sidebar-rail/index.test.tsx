import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ReactElement, ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  // GT's testing entry renders the English source with no provider.
  const sourceGT = await (await import("gt-react/testing")).getGT();
  return { ...gt, useGT: () => sourceGT };
});
// Base UI's tooltip reads `window`; the rail's buttons and their tooltip text are what this reads.
vi.mock("~/components/ui/tooltip", () => ({
  TooltipProvider: ({ children }: { children?: ReactNode }) => <>{children}</>,
  Tooltip: ({ children }: { children?: ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ render }: { render: ReactElement }) => render,
  TooltipPopup: ({ children }: { children?: ReactNode }) => <span data-tooltip="">{children}</span>,
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn(), useRouter: () => ({}) }));
vi.mock("~/fd/factory", () => ({ useFactoryThreadStatus: () => null }));
vi.mock("~/fd/work-management", () => ({ settingsNavigationFor: () => ({ to: "/settings" }) }));

import { SidebarThreadRail } from "./index";

const environmentId = EnvironmentId.make("env-a");

const shell = (id: string, overrides: Partial<EnvironmentThreadShell>) =>
  ({
    environmentId,
    id: ThreadId.make(id),
    projectId: ProjectId.make("project-a"),
    title: id,
    branch: null,
    lastVisitedAt: undefined,
    latestRun: null,
    runtime: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    pendingGuestMessageCount: 0,
    blockedOnThreadWait: false,
    connectionPhase: "connected",
    remoteWorking: false,
    ...overrides,
  }) as unknown as EnvironmentThreadShell;

let renderer: ReactTestRenderer | null = null;
afterEach(() => {
  act(() => renderer?.unmount());
  renderer = null;
});

const railButton = (root: ReactTestInstance, threadId: string) =>
  root.find(
    (node) =>
      node.type === "button" &&
      typeof node.props["data-sidebar-rail-thread"] === "string" &&
      node.props["data-sidebar-rail-thread"].endsWith(threadId),
  );

const markIconClass = (button: ReactTestInstance) => {
  const badge = button.find((node) => node.props["data-thread-status-mark"] !== undefined);
  const svg = badge.find((node) => node.type === "svg");
  return String(svg.props.className);
};

describe("SidebarThreadRail", () => {
  it("draws a limited thread and an approval thread with different marks, each named", () => {
    act(() => {
      renderer = create(
        <SidebarThreadRail
          threads={[
            shell("limited-thread", {
              runtime: {
                status: "failed",
                lastErrorClass: "usage_limit",
              } as EnvironmentThreadShell["runtime"],
            }),
            shell("approval-thread", { hasPendingApprovals: true }),
          ]}
          activeThreadKey={null}
          projectByKey={new Map()}
          projectDisplayNameByKey={new Map()}
          isElectron={false}
          onNewThread={() => {}}
          onThreadActivate={() => {}}
        />,
      );
    });
    const root = renderer!.root;
    const limited = railButton(root, "limited-thread");
    const approval = railButton(root, "approval-thread");

    const limitedIcon = markIconClass(limited);
    const approvalIcon = markIconClass(approval);
    expect(limitedIcon).toContain("lucide-gauge");
    expect(approvalIcon).toContain("lucide-shield-question");
    expect(limitedIcon).not.toBe(approvalIcon);

    expect(limited.props["aria-label"]).toContain("Limited");
    expect(approval.props["aria-label"]).toContain("Approval");
    const tooltipText = (button: ReactTestInstance) => {
      const item = root.find(
        (node) => node.type === "li" && node.findAll((child) => child === button).length > 0,
      );
      const popup = item.find((node) => node.props["data-tooltip"] === "");
      const text = (node: ReactTestInstance | string): string =>
        typeof node === "string" ? node : node.children.map(text).join("");
      return text(popup);
    };
    expect(tooltipText(limited)).toContain("Limited");
    expect(tooltipText(approval)).toContain("Approval");
  });
});

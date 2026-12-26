/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { WORK_MANAGEMENT_CAPABILITY, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const world = vi.hoisted(() => ({
  alert: vi.fn(),
  sources: [] as ReadonlyArray<unknown>,
}));
const { Button } = vi.hoisted(() => ({
  Button: ({
    children,
    accessibilityLabel,
    label,
    onPress,
  }: {
    children?: ReactNode;
    accessibilityLabel?: string;
    label?: string;
    onPress?: () => void;
  }) => (
    <button aria-label={accessibilityLabel ?? label} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("react-native", () => ({
  Alert: { alert: world.alert },
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  AppTextInput: () => null,
}));
vi.mock("../../components/ui/ErrorBanner", () => ({ ErrorBanner: () => null }));
vi.mock("../../components/ui/Notice", () => ({ Notice: () => null }));
vi.mock("../../components/ui/ListRowLayout", () => ({
  ListRowLayout: ({ label }: { label: string }) => <div role="row" aria-label={label} />,
}));
vi.mock("../../components/ui/ListSection", () => ({
  ListSection: ({ children }: { children?: ReactNode }) => <section>{children}</section>,
}));
vi.mock("../../components/ui/RowPressable", () => ({ RowPressable: Button }));
vi.mock("../../components/ui/SegmentedControl", () => ({ SegmentedControl: () => null }));
vi.mock("../../components/ui/ThemedSwitch", () => ({ ThemedSwitch: () => null }));
vi.mock("../../components/StatusPill", () => ({ StatusPill: () => null }));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({ data: { sources: world.sources }, error: null }),
}));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => true }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("./shared", () => ({
  Action: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button aria-label={label} onClick={onPress} />
  ),
  Field: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  workCommandError: () => "failed",
}));
vi.mock("./state", () => ({
  useWorkWritable: () => true,
  workCommands: {},
  workEnvironment: { sources: () => "sources" },
}));

import { WorkSources } from "./WorkSources";

const environmentId = EnvironmentId.make("env-a");
const projectId = ProjectId.make("project-a");
const sentry = {
  sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
  projectId,
  kind: "sentry",
  label: "Sentry",
  identity: "acme",
  state: "active",
  version: 1,
  health: { status: "ok", message: null },
  credential: { configured: true },
  capabilities: { closeOnMerge: false },
  config: { kind: "sentry", organization: "acme", projects: ["web"], baseUrl: "https://sentry.io" },
};

let root: Root;
let container: HTMLElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  world.sources = [sentry];
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it("asks before removing a token, with Cancel beside Remove token", async () => {
  act(() =>
    root.render(
      <WorkSources
        project={{ environmentId, id: projectId } as Parameters<typeof WorkSources>[0]["project"]}
        serverConfig={
          {
            environment: { capabilities: { workManagement: WORK_MANAGEMENT_CAPABILITY } },
          } as unknown as Parameters<typeof WorkSources>[0]["serverConfig"]
        }
        environmentLabel="This Mac"
      />,
    ),
  );
  await act(async () => {
    container.querySelector<HTMLElement>('[aria-label="Remove token"]')!.click();
  });
  expect(world.alert).toHaveBeenCalledTimes(1);
  const [, , buttons] = world.alert.mock.calls[0] as [string, string, Array<{ text: string }>];
  expect(buttons.map((button) => button.text)).toEqual(["Cancel", "Remove token"]);
});

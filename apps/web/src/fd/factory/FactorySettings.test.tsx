import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { FactoryProjectSettings } from "@t3tools/contracts/fd/factory";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import * as Schema from "effect/Schema";
import type { ReactNode } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { describe, expect, it, vi } from "vite-plus/test";

// GT is initialized only in the browser; this resolves its hooks to English like `m()` does.
vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  const sourceGT = await (await import("gt-react/testing")).getGT();
  const passthrough = ({ children }: { children?: unknown }) => children ?? null;
  return {
    ...gt,
    useGT: () => sourceGT,
    useMessages: () => gt.mFallback,
    useLocale: () => "en",
    T: passthrough,
    Var: passthrough,
  };
});

const SETTINGS = Schema.decodeSync(FactoryProjectSettings)({
  verifyCommand: { executable: "vp", args: ["test"] },
  roles: {
    planner: { instanceId: "claudeAgent", model: "planner-model" },
    author: { instanceId: "claudeAgent", model: "author-model" },
  },
  pipeline: { planApproval: "automatic" },
});

const save = vi.hoisted(() =>
  vi.fn(async (request: { input: { settings: unknown } }) => ({
    _tag: "Success" as const,
    value: request.input.settings,
  })),
);

vi.mock("@effect/atom-react", () => ({
  // Every grant and feature on, except command discovery, which this form would run on open.
  useAtomValue: (atom: unknown) => (atom === "providers" ? [] : atom !== "discover"),
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("../../state/entities", () => ({ useServerConfigs: () => new Map() }));
vi.mock("../../state/environments", () => ({
  useConnectedEnvironmentIds: () => ["env-a"],
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (query: unknown) => ({
    data: query === "settings" ? SETTINGS : null,
    error: null,
    refresh: () => undefined,
  }),
}));
vi.mock("../../state/server", () => ({
  providersIgnoringCheckedAtAtom: () => "providers",
  serverEnvironment: { scheduledTasksLive: () => "scheduledTasks" },
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command?: { name?: string }) =>
    command?.name === "setSettings" ? save : vi.fn(),
}));
vi.mock("../../hooks/useSettings", () => ({ useClientSettings: () => "locale" }));
vi.mock("../../components/settings/settingsLayout", () => ({
  SettingsSection: ({ children }: { children?: ReactNode }) => <section>{children}</section>,
  scrollToSettingsTarget: () => undefined,
  useSettingsSearchTarget: () => undefined,
}));
vi.mock("./CheckMainNow", () => ({
  CheckMainNow: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("./hooks", () => ({ useClearFactorySetupRefusal: () => () => undefined }));
vi.mock("./state", () => ({
  factoryEnvironment: {
    supported: () => "supported",
    pipeline: () => "pipeline",
    settings: () => "settings",
    deliveries: () => "deliveries",
    buildBehind: () => "buildBehind",
    mainCheck: () => "mainCheck",
    mainCheckRunning: () => "mainCheckRunning",
    setSettings: { name: "setSettings", permissionAtom: () => "write" },
    discoverCommands: { name: "discoverCommands", permissionAtom: () => "discover" },
  },
}));
vi.mock("../../components/ui/button", () => ({
  Button: (props: object) => <button {...props} />,
}));
vi.mock("../../components/ui/checkbox", () => ({
  Checkbox: (props: object) => <input type="checkbox" {...props} />,
}));
vi.mock("../../components/ui/input", () => ({ Input: (props: object) => <input {...props} /> }));
vi.mock("../../components/ui/textarea", () => ({
  Textarea: (props: object) => <textarea {...props} />,
}));
vi.mock("../../components/ui/switch", () => ({
  Switch: (props: object) => <input type="checkbox" {...props} />,
}));
vi.mock("../../components/ui/select", () => {
  const Part = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    Select: ({ children }: { children?: ReactNode }) => <div data-select>{children}</div>,
    SelectItem: Part,
    SelectPopup: Part,
    SelectTrigger: Part,
    SelectValue: Part,
  };
});
vi.mock("../../components/ui/toggle-group", () => ({
  ToggleGroup: ({ children }: { children?: ReactNode }) => <div role="group">{children}</div>,
  Toggle: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));

import { FactorySettings } from "./FactorySettings";

const project = {
  environmentId: EnvironmentId.make("env-a"),
  id: ProjectId.make("project-a"),
} as EnvironmentProject;

const render = () => {
  let renderer: ReactTestRenderer | undefined;
  act(() => {
    renderer = create(<FactorySettings project={project} environmentLabel="Local" />);
  });
  if (renderer === undefined) throw new Error("Nothing rendered.");
  return renderer;
};

const textOf = (renderer: ReactTestRenderer) => JSON.stringify(renderer.toJSON());

describe("FactorySettings", () => {
  it("shows no Planner picker and no Approve plan row; Role models names author and reviewer", () => {
    const text = textOf(render());
    expect(text).toContain("Author");
    expect(text).toContain("Reviewer");
    expect(text).toContain("the reviewer's default is the author's");
    expect(text).not.toMatch(/planner/i);
    expect(text).not.toMatch(/approve plan/i);
  });

  it("writes the stored planner model and plan approval back unchanged on save", async () => {
    save.mockClear();
    const renderer = render();
    const effort = renderer.root.findByProps({ "aria-label": "High-risk effort" });
    act(() => effort.props.onChange({ target: { value: "high" } }));
    const saveButton = renderer.root.find(
      (node) => node.type === "button" && node.props.children === "Save",
    );
    await act(async () => saveButton.props.onClick());

    expect(save).toHaveBeenCalledOnce();
    const saved = save.mock.calls[0]![0].input.settings as FactoryProjectSettings;
    expect(saved.highRiskEffort).toBe("high");
    expect(saved.roles.planner).toEqual(SETTINGS.roles.planner);
    expect(saved.pipeline.planApproval).toBe("automatic");
  });
});

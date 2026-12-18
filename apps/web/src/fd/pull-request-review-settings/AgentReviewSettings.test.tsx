import type { ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { AgentReviewSettings as AgentReviewSettingsValue } from "@t3tools/contracts/fd/agent-review";

const DEFAULTS: AgentReviewSettingsValue = {
  modelSelection: null,
  instructions: "",
  checkCommands: "",
  blockingSeverities: ["blocking"],
};

const mocks = vi.hoisted(() => ({
  settings: null as unknown as { agentReview: AgentReviewSettingsValue },
  update: vi.fn(),
  writable: true,
}));

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  const sourceGT = await (await import("gt-react/testing")).getGT();
  const passthrough = ({ children }: { children?: unknown }) => children ?? null;
  return { ...gt, useGT: () => sourceGT, useMessages: () => gt.mFallback, T: passthrough };
});
vi.mock("~/components/ui/button", () => ({
  Button: (props: object) => <button {...props} />,
}));
vi.mock("~/components/ui/textarea", () => ({
  Textarea: (props: object) => <textarea {...props} />,
}));
vi.mock("~/components/ui/checkbox", () => ({
  Checkbox: ({
    onCheckedChange,
    checked,
    ...props
  }: {
    onCheckedChange: (checked: boolean) => void;
    checked: boolean;
  }) => (
    <input
      type="checkbox"
      checked={checked}
      onChange={() => onCheckedChange(!checked)}
      {...props}
    />
  ),
}));
vi.mock("~/components/settings/settingsLayout", () => ({
  SETTINGS_PICKER_TRIGGER_CLASSNAME: "",
  SettingsSection: ({ children }: { children?: ReactNode }) => <section>{children}</section>,
  SettingsRow: ({ description, children }: { description: string; children?: ReactNode }) => (
    <div>
      <p data-hint>{description}</p>
      {children}
    </div>
  ),
}));
vi.mock("~/components/settings/SettingsScopeContext", () => {
  const scope = {
    scope: { kind: "project", label: "App", members: [{ isScratch: false }] },
    target: { environmentId: "env-1", projectId: "project-1" },
    get targets() {
      return [{ settings: mocks.settings }];
    },
  };
  return { useOptionalSettingsScope: () => scope, useSettingsScope: () => scope };
});
vi.mock("~/components/settings/useScopedSettings", () => ({
  useScopedSettings: (select?: (settings: unknown) => unknown) =>
    select === undefined ? mocks.settings : select(mocks.settings),
  useScopedSettingsWriteAllowed: () => mocks.writable,
  useUpdateScopedSettings: () => mocks.update,
}));
vi.mock("~/components/settings/useScopedModelAvailability", () => ({
  useScopedModelDisabledReason: () => () => null,
}));
vi.mock("~/components/settings/ProjectDefaultsSettings.logic", () => ({
  resolveDefaultModelSettingsPresentation: () => ({
    selection: { instanceId: "claudeAgent", model: "sonnet" },
  }),
}));
vi.mock("~/components/chat/ProviderModelPicker", () => ({
  ProviderModelPicker: ({
    model,
    triggerLabel,
    onInstanceModelChange,
  }: {
    model: string;
    triggerLabel?: string;
    onInstanceModelChange: (instanceId: string, model: string) => void;
  }) => (
    <button data-model-picker onClick={() => onInstanceModelChange("claudeAgent", "opus")}>
      {triggerLabel ?? model}
    </button>
  ),
}));
vi.mock("~/modelSelection", () => ({ getCustomModelOptionsByInstance: () => new Map() }));
vi.mock("~/providerInstances", () => ({ providerInstanceEntriesFor: () => [] }));
vi.mock("~/state/environments", () => ({ useEnvironmentProviders: () => new Map() }));
vi.mock("~/state/server", () => ({ EMPTY_SERVER_PROVIDERS: [] }));
vi.mock("../pull-request-review", () => ({
  SEVERITIES: ["blocking", "should-fix", "nit"],
  useSeverityLabel: () => (severity: string) =>
    ({ blocking: "Blocking", "should-fix": "Should fix", nit: "Nit" })[severity],
}));

import { AgentReviewSettings } from "./AgentReviewSettings";

const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
const button = (view: ReactTestRenderer, text: string) => {
  const found = view.root
    .findAll((node) => node.type === "button")
    .find((node) => textOf(node) === text);
  if (found === undefined) throw new Error(`No button "${text}"`);
  return found;
};
const field = (view: ReactTestRenderer, label: string) =>
  view.root.find((node) => typeof node.type === "string" && node.props["aria-label"] === label);

let view: ReactTestRenderer | null = null;
const render = async () => {
  await act(async () => {
    view = create(<AgentReviewSettings />);
  });
  return view!;
};

beforeEach(() => {
  mocks.settings = { agentReview: DEFAULTS };
  mocks.update.mockReset();
  mocks.writable = true;
});
afterEach(async () => {
  if (view !== null) await act(async () => view!.unmount());
  view = null;
});

it("says Review with agent uses these settings", async () => {
  const section = await render();
  expect(textOf(section.root.find((node) => node.props["data-hint"] === true))).toBe(
    "Review with agent uses these for this project's pull requests.",
  );
});

it("saves the model, instructions, check commands and blocking severities, and reloads them", async () => {
  const section = await render();
  expect(textOf(button(section, "Project default"))).toBe("Project default");
  expect(button(section, "Save").props.disabled).toBe(true);

  await act(async () => button(section, "Project default").props.onClick());
  await act(async () =>
    field(section, "Review instructions").props.onChange({
      target: { value: "  Check the migrations. " },
    }),
  );
  await act(async () =>
    field(section, "Check commands").props.onChange({
      target: { value: "vp run typecheck\nvp test run" },
    }),
  );
  await act(async () => field(section, "Should fix").props.onChange());
  await act(async () => button(section, "Save").props.onClick());

  const saved: AgentReviewSettingsValue = {
    modelSelection: { instanceId: "claudeAgent", model: "opus" } as never,
    instructions: "Check the migrations.",
    checkCommands: "vp run typecheck\nvp test run",
    blockingSeverities: ["blocking", "should-fix"],
  };
  expect(mocks.update).toHaveBeenCalledWith({ agentReview: saved });

  // The environment answers with what it stored; the form shows it, with nothing left to save.
  mocks.settings = { agentReview: saved };
  await act(async () => section.update(<AgentReviewSettings />));
  expect(textOf(button(section, "opus"))).toBe("opus");
  expect(field(section, "Review instructions").props.value).toBe("Check the migrations.");
  expect(field(section, "Check commands").props.value).toBe("vp run typecheck\nvp test run");
  expect(field(section, "Should fix").props.checked).toBe(true);
  expect(field(section, "Nit").props.checked).toBe(false);
  expect(button(section, "Save").props.disabled).toBe(true);

  // Back to the project's default model.
  await act(async () => button(section, "Use project default").props.onClick());
  await act(async () => button(section, "Save").props.onClick());
  expect(mocks.update).toHaveBeenLastCalledWith({
    agentReview: { ...saved, modelSelection: null },
  });
});

it("cannot save without the settings grant", async () => {
  mocks.writable = false;
  const section = await render();
  expect(field(section, "Review instructions").props.disabled).toBe(true);
  expect(button(section, "Save").props.disabled).toBe(true);
});

it("does not count a trailing newline after the check commands as an edit", async () => {
  mocks.settings = { agentReview: { ...DEFAULTS, checkCommands: "vp run typecheck" } };
  const section = await render();

  await act(async () =>
    field(section, "Check commands").props.onChange({
      target: { value: "vp run typecheck\n" },
    }),
  );
  expect(field(section, "Check commands").props.value).toBe("vp run typecheck\n");
  expect(button(section, "Save").props.disabled).toBe(true);
  expect(button(section, "Discard changes").props.disabled).toBe(true);

  // A blank line between commands is an edit, saved as typed.
  await act(async () =>
    field(section, "Check commands").props.onChange({
      target: { value: "vp run typecheck\n\nvp test run\n" },
    }),
  );
  expect(button(section, "Save").props.disabled).toBe(false);
  await act(async () => button(section, "Save").props.onClick());
  expect(mocks.update).toHaveBeenCalledWith({
    agentReview: { ...DEFAULTS, checkCommands: "vp run typecheck\n\nvp test run" },
  });
});

it("does not count a trailing space on the instructions as an edit, but a new word is", async () => {
  mocks.settings = { agentReview: { ...DEFAULTS, instructions: "Check the migrations." } };
  const section = await render();

  await act(async () =>
    field(section, "Review instructions").props.onChange({
      target: { value: "Check the migrations. " },
    }),
  );
  expect(field(section, "Review instructions").props.value).toBe("Check the migrations. ");
  expect(button(section, "Save").props.disabled).toBe(true);
  expect(button(section, "Discard changes").props.disabled).toBe(true);

  await act(async () =>
    field(section, "Review instructions").props.onChange({
      target: { value: "Check the migrations.  Twice " },
    }),
  );
  expect(button(section, "Save").props.disabled).toBe(false);
  await act(async () => button(section, "Save").props.onClick());
  expect(mocks.update).toHaveBeenCalledWith({
    agentReview: { ...DEFAULTS, instructions: "Check the migrations.  Twice" },
  });
});

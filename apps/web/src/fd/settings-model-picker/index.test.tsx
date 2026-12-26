import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  projectDefault: null as ModelSelection | null,
}));

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  const sourceGT = await (await import("gt-react/testing")).getGT();
  const passthrough = ({ children }: { children?: unknown }) => children ?? null;
  return { ...gt, useGT: () => sourceGT, useMessages: () => gt.mSource, T: passthrough };
});
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }));
vi.mock("~/components/ui/button", () => ({
  Button: (props: object) => <button {...props} />,
}));
vi.mock("~/components/chat/ProviderModelPicker", () => ({
  ProviderModelPicker: ({ model }: { model: string }) => <span>picker:{model}</span>,
}));
vi.mock("~/components/chat/TraitsPicker", () => ({ TraitsPicker: () => null }));
vi.mock("~/components/settings/ProjectDefaultsSettings.logic", () => ({
  resolveDefaultModelSettingsPresentation: () => ({ selection: mocks.projectDefault }),
}));
vi.mock("~/components/settings/settingsLayout", () => ({
  SETTINGS_PICKER_TRIGGER_CLASSNAME: "",
}));
vi.mock("@t3tools/shared/projectSettings", () => ({
  resolveProjectSettings: () => ({ settings: { defaultModelSelection: null } }),
}));
vi.mock("~/hooks/useSettings", () => ({ useEnvironmentSettings: () => ({}) }));
vi.mock("~/modelSelection", () => ({ getCustomModelOptionsByInstance: () => new Map() }));
vi.mock("~/providerInstances", () => ({ providerInstanceEntriesFor: () => [] }));
vi.mock("~/state/environments", () => ({ useEnvironmentProviders: () => new Map() }));
vi.mock("~/state/server", () => ({ EMPTY_SERVER_PROVIDERS: [] }));

import { SettingsModelPicker } from "./index";

const ENVIRONMENT = "env-1" as EnvironmentId;

const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
const buttons = (view: ReactTestRenderer) =>
  view.root.findAll((node) => node.type === "button").map((node) => textOf(node));
const press = (view: ReactTestRenderer, text: string) => {
  const found = view.root
    .findAll((node) => node.type === "button")
    .find((node) => textOf(node) === text);
  if (found === undefined) throw new Error(`No button "${text}"`);
  act(() => found.props.onClick());
};

let view: ReactTestRenderer | undefined;
const render = (disabled: boolean) => {
  act(() => {
    view = create(
      <SettingsModelPicker
        environmentId={ENVIRONMENT}
        projectId={"project-1" as ProjectId}
        value={null}
        ariaLabel="Author model"
        disabled={disabled}
        onChange={() => {}}
      />,
    );
  });
  return view!;
};

beforeEach(() => {
  mocks.navigate.mockReset();
  mocks.projectDefault = null;
});
afterEach(() => {
  act(() => view?.unmount());
  view = undefined;
});

it.each([false, true])(
  "with no provider, offers provider settings beside the fault (disabled: %s)",
  (disabled) => {
    const rendered = render(disabled);
    expect(textOf(rendered.root)).toContain("No providers available");
    expect(buttons(rendered)).toEqual(["Open provider settings"]);

    press(rendered, "Open provider settings");

    expect(mocks.navigate).toHaveBeenCalledWith({
      to: "/settings/providers",
      search: { environmentId: ENVIRONMENT },
    });
  },
);

it("with a model to show, draws the picker and no provider settings button", () => {
  mocks.projectDefault = { instanceId: "claudeAgent", model: "opus" } as ModelSelection;
  const rendered = render(false);
  expect(textOf(rendered.root)).toContain("picker:opus");
  expect(textOf(rendered.root)).not.toContain("No providers available");
  expect(buttons(rendered)).toEqual([]);
});

import type { CodeQualityConnectionState } from "@t3tools/contracts/fd/code-quality";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  save: vi.fn(),
  test: vi.fn(),
  remove: vi.fn(),
  state: null as unknown,
  writable: true,
}));

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  const sourceGT = await (await import("gt-react/testing")).getGT();
  const passthrough = ({ children }: { children?: unknown }) => children ?? null;
  return {
    ...gt,
    useGT: () => sourceGT,
    useMessages: () => gt.mFallback,
    T: passthrough,
    Var: passthrough,
  };
});
vi.mock("../../components/ui/button", () => ({
  Button: ({ render: _render, ...props }: { render?: unknown }) => <button {...props} />,
}));
vi.mock("../../components/ui/input", () => ({
  Input: ({ size: _size, ...props }: { size?: unknown }) => <input {...props} />,
}));
vi.mock("../../components/settings/SecretInput", () => ({
  SecretInput: ({ size: _size, configured: _configured, ...props }: Record<string, unknown>) => (
    <input type="password" {...props} />
  ),
}));
vi.mock("../../components/ui/switch", () => ({ Switch: () => null }));
vi.mock("../../components/ui/alert", () => ({
  Alert: ({ children }: { children?: unknown }) => <div role="alert">{children as never}</div>,
  AlertDescription: ({ children }: { children?: unknown }) => <p>{children as never}</p>,
}));
vi.mock("../../components/settings/settingsLayout", () => ({
  SettingsSection: ({ children }: { children?: unknown }) => <section>{children as never}</section>,
  SettingsRow: ({
    description,
    status,
    control,
    children,
  }: {
    description?: unknown;
    status?: unknown;
    control?: unknown;
    children?: unknown;
  }) => (
    <div>
      <p data-description>
        {description as never}
        {status as never}
      </p>
      {control as never}
      {children as never}
    </div>
  ),
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => mocks.writable }));
vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  squashAtomCommandFailure: () => new Error("SonarQube is down"),
}));
vi.mock("./state", () => ({
  codeQualityEnvironment: { connection: () => null },
  codeQualityCommands: {
    saveConnection: { permissionAtom: () => null },
    testConnection: {},
    removeConnection: {},
  },
}));
vi.mock("../../state/environments", () => ({ useConnectedEnvironmentIds: () => ["env-a"] }));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({ data: mocks.state, refresh: () => {} }),
}));
vi.mock("../../state/use-atom-command", async () => {
  const { codeQualityCommands } = await import("./state");
  return {
    useAtomCommand: (command: unknown) =>
      command === codeQualityCommands.saveConnection
        ? mocks.save
        : command === codeQualityCommands.testConnection
          ? mocks.test
          : mocks.remove,
  };
});

import { CodeQualitySettings } from "./CodeQualitySettings";

const SAVED_URL = "https://sonar.acme.test";
const savedState = {
  connection: {
    serverUrl: SAVED_URL,
    organization: "acme",
    projectKey: "acme_app",
    hasToken: true,
    gateBlocksDelivery: false,
  },
  detected: { serverUrl: null, organization: null, projectKey: null },
} as unknown as CodeQualityConnectionState;

const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
const button = (view: ReactTestRenderer, text: string) => {
  const found = view.root
    .findAll((node) => node.type === "button")
    .find((node) => textOf(node) === text);
  if (found === undefined) throw new Error(`No button "${text}"`);
  return found;
};
const inputs = (view: ReactTestRenderer) => view.root.findAll((node) => node.type === "input");
const serverUrlBox = (view: ReactTestRenderer) =>
  view.root.find(
    (node) => node.type === "input" && node.props.placeholder === "https://sonarqube.example.com",
  );
const projectKeyBox = (view: ReactTestRenderer) =>
  view.root.find((node) => node.type === "input" && node.props.placeholder === "my_project");
const tokenBox = (view: ReactTestRenderer) =>
  view.root.find((node) => node.type === "input" && node.props.type === "password");
const click = (view: ReactTestRenderer, text: string) =>
  act(async () => button(view, text).props.onClick());
const type = (box: ReactTestInstance, value: string) =>
  act(async () => box.props.onChange({ target: { value } }));
const alerts = (view: ReactTestRenderer) =>
  view.root.findAll((node) => node.type === "div" && node.props.role === "alert");

let view: ReactTestRenderer | null = null;
const render = async () => {
  await act(async () => {
    view = create(
      <CodeQualitySettings
        project={{ id: "project-1", environmentId: "env-1" } as never}
        environmentLabel="Local"
      />,
    );
  });
  return view!;
};

beforeEach(() => {
  mocks.save.mockReset();
  mocks.test.mockReset();
  mocks.remove.mockReset();
  mocks.state = savedState;
  mocks.writable = true;
});
afterEach(async () => {
  if (view !== null) await act(async () => view!.unmount());
  view = null;
});

it("opens the saved connection and an empty token after Cancel", async () => {
  const page = await render();
  await click(page, "Edit");
  expect(serverUrlBox(page).props.value).toBe(SAVED_URL);
  await type(serverUrlBox(page), "https://elsewhere.test");
  await type(tokenBox(page), "squ_abandoned");
  await click(page, "Cancel");
  expect(inputs(page)).toHaveLength(0);

  await click(page, "Edit");
  expect(serverUrlBox(page).props.value).toBe(SAVED_URL);
  expect(projectKeyBox(page).props.value).toBe("acme_app");
  expect(tokenBox(page).props.value).toBe("");
});

it("clears a failed Test connection's error on Cancel", async () => {
  mocks.test.mockResolvedValue({ _tag: "Failure", cause: null });
  const page = await render();
  await click(page, "Edit");
  await click(page, "Test connection");
  expect(mocks.test).toHaveBeenCalledOnce();
  expect(alerts(page).map(textOf)).toEqual(["SonarQube is down"]);

  await click(page, "Cancel");
  expect(alerts(page)).toHaveLength(0);
});

const held = () => {
  let settle: (result: unknown) => void = () => {};
  const promise = new Promise((resolve) => {
    settle = resolve;
  });
  return { promise, settle: (result: unknown) => act(async () => settle(result)) };
};

it.each([
  ["succeeds", { _tag: "Success", value: { ok: true, message: "Quality gate found." } }],
  ["fails", { _tag: "Failure", cause: null }],
])("shows nothing when a Test connection that %s answers after Cancel", async (_, result) => {
  const request = held();
  mocks.test.mockReturnValue(request.promise);
  const page = await render();
  await click(page, "Edit");
  await click(page, "Test connection");
  expect(button(page, "Cancel").props.disabled).toBeFalsy();
  await click(page, "Cancel");
  await request.settle(result);
  expect(alerts(page)).toHaveLength(0);
  expect(inputs(page)).toHaveLength(0);
});

it("shows a held Test connection's answer when the form is still open", async () => {
  const request = held();
  mocks.test.mockReturnValue(request.promise);
  const page = await render();
  await click(page, "Edit");
  await click(page, "Test connection");
  await request.settle({ _tag: "Success", value: { ok: true, message: "Quality gate found." } });
  expect(alerts(page).map(textOf)).toEqual(["Quality gate found."]);
});

it("still says Connected when a Save answers after Cancel", async () => {
  const request = held();
  mocks.save.mockReturnValue(request.promise);
  const page = await render();
  await click(page, "Edit");
  await act(async () =>
    page.root.find((node) => node.type === "form").props.onSubmit({ preventDefault() {} }),
  );
  await click(page, "Cancel");
  await request.settle({ _tag: "Success", value: undefined });
  expect(alerts(page).map(textOf)).toEqual(["Connected."]);
});

it("saves the typed project key", async () => {
  mocks.save.mockResolvedValue({ _tag: "Success", value: undefined });
  const page = await render();
  await click(page, "Edit");
  await type(projectKeyBox(page), "acme_other");
  await act(async () =>
    page.root.find((node) => node.type === "form").props.onSubmit({ preventDefault() {} }),
  );
  expect(mocks.save).toHaveBeenCalledWith(
    expect.objectContaining({
      environmentId: "env-1",
      input: expect.objectContaining({ projectKey: "acme_other", serverUrl: SAVED_URL }),
    }),
  );
  expect(inputs(page)).toHaveLength(0);
});

it("keeps what was typed when Save fails", async () => {
  mocks.save.mockResolvedValue({ _tag: "Failure", cause: null });
  const page = await render();
  await click(page, "Edit");
  await type(projectKeyBox(page), "acme_other");
  await act(async () =>
    page.root.find((node) => node.type === "form").props.onSubmit({ preventDefault() {} }),
  );
  expect(projectKeyBox(page).props.value).toBe("acme_other");
  expect(alerts(page).map(textOf)).toEqual(["SonarQube is down"]);
});

const VIEW_ONLY = "This session can view the SonarQube connection but can't change it.";
const descriptions = (view: ReactTestRenderer) =>
  view.root
    .findAll((node) => node.type === "p" && node.props["data-description"] === true)
    .map(textOf);

it("says why the controls are greyed when the session cannot save the connection", async () => {
  mocks.writable = false;
  const page = await render();
  expect(descriptions(page).filter((text) => text.includes(VIEW_ONLY))).toHaveLength(1);
  expect(button(page, "Edit").props.disabled).toBe(true);
  expect(button(page, "Remove").props.disabled).toBe(true);
});

it("says why when no connection is saved and the session cannot save one", async () => {
  mocks.writable = false;
  mocks.state = { ...savedState, connection: null };
  const page = await render();
  expect(descriptions(page).filter((text) => text.includes(VIEW_ONLY))).toHaveLength(1);
  expect(button(page, "Connect").props.disabled).toBe(true);
});

it("shows no view-only line when the session can save the connection", async () => {
  const page = await render();
  expect(descriptions(page).some((text) => text.includes(VIEW_ONLY))).toBe(false);
  mocks.state = { ...savedState, connection: null };
  await act(async () => view!.unmount());
  const empty = await render();
  expect(descriptions(empty).some((text) => text.includes(VIEW_ONLY))).toBe(false);
});

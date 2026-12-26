/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

type TextProps = { children?: ReactNode; accessibilityLabel?: string; selectable?: boolean };
type InputProps = {
  accessibilityLabel: string;
  value: string;
  editable?: boolean;
  onChangeText: (value: string) => void;
};

vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Pressable: ({
    children,
    disabled,
    onPress,
  }: {
    children?: ReactNode;
    disabled?: boolean;
    onPress: () => void;
  }) => (
    <button type="button" disabled={Boolean(disabled)} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children, accessibilityLabel, selectable }: TextProps) => (
    <span aria-label={accessibilityLabel} data-selectable={selectable ? "true" : undefined}>
      {children}
    </span>
  ),
  AppTextInput: ({ accessibilityLabel, value, editable, onChangeText }: InputProps) => (
    <input
      aria-label={accessibilityLabel}
      value={value}
      disabled={editable === false}
      onChange={(event) => onChangeText(event.currentTarget.value)}
    />
  ),
}));
vi.mock("../../components/ui/ListSection", () => ({
  ListSection: ({ children }: { children?: ReactNode }) => <section>{children}</section>,
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => true }));
vi.mock("@t3tools/client-runtime/state/runtime", () => ({ createEnvironmentRpcCommand: vi.fn() }));
vi.mock("@t3tools/client-runtime/fd/multirepo", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@t3tools/client-runtime/fd/multirepo")>()),
  createRepositoryCommands: () => ({ setRepositories: { permissionAtom: () => ({}) } }),
  supportsRepositories: () => true,
}));
vi.mock("../../connection/runtime", () => ({ connectionAtomRuntime: {} }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("gt-react-native", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react-native")>();
  // The testing entry renders the English source with no provider and no React.
  const sourceGT = await gt.getGT();
  return { ...gt, useGT: () => sourceGT, useMessages: () => () => "" };
});

import { RepositorySettings } from "./RepositorySettings";

const project = {
  environmentId: "env-1",
  id: "project-1",
  title: "app",
  workspaceRoot: "/src/app",
  repositories: [
    { id: "app", name: "app", rootPath: "/src/app" },
    { id: "lib", name: "lib", rootPath: "/src/very/long/path/to/the/shared/lib" },
  ],
} as unknown as EnvironmentProject;

const pathLabel = (number: number) => `Repository ${number} path on Laptop`;

async function renderSection() {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <RepositorySettings
        project={project}
        serverConfig={{ environment: {} } as never}
        environmentLabel="Laptop"
      />,
    ),
  );
  return {
    container,
    input: (label: string) =>
      container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`),
    text: (label: string) => container.querySelector<HTMLElement>(`span[aria-label="${label}"]`),
    press: (label: string) =>
      act(async () =>
        [...container.querySelectorAll("button")].find((b) => b.textContent === label)!.click(),
      ),
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("RepositorySettings paths", () => {
  it("shows the primary and saved paths as selectable text, not boxes", async () => {
    const section = await renderSection();
    try {
      for (const [number, path] of [
        [1, "/src/app"],
        [2, "/src/very/long/path/to/the/shared/lib"],
      ] as const) {
        expect(section.input(pathLabel(number))).toBeNull();
        const text = section.text(`${pathLabel(number)}, ${path}`);
        expect(text?.textContent).toBe(path);
        expect(text?.dataset.selectable).toBe("true");
      }
      expect(section.input("Repository 2 name")?.disabled).toBe(false);
    } finally {
      section.unmount();
    }
  });

  it("gives a row added and not saved a path box that takes typing", async () => {
    const section = await renderSection();
    try {
      await section.press("Add repository");
      expect(section.container.querySelector('span[aria-label^="Repository 3 path"]')).toBeNull();
      const input = section.input(pathLabel(3))!;
      expect(input.disabled).toBe(false);

      await act(async () => {
        const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
        setValue.call(input, "/src/docs");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(section.input(pathLabel(3))?.value).toBe("/src/docs");
    } finally {
      section.unmount();
    }
  });
});

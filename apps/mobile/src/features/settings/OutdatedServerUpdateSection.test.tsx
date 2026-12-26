/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  describe: vi.fn(),
  update: vi.fn(),
  findEnvironmentUpdate: vi.fn(),
}));

vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({
    children,
    className,
    accessibilityRole,
  }: {
    children?: ReactNode;
    className?: string;
    accessibilityRole?: string;
  }) => (
    <p className={className} role={accessibilityRole}>
      {children}
    </p>
  ),
}));
vi.mock("../../components/ui/Dialog", () => ({ alert: vi.fn() }));
vi.mock("../../components/ui/ListActionRow", () => ({
  ListActionRow: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button onClick={onPress}>{label}</button>
  ),
}));
vi.mock("./components/SettingsSection", () => ({
  SettingsSection: ({ title, children }: { title: string; children?: ReactNode }) => (
    <section aria-label={title}>{children}</section>
  ),
}));
vi.mock("../../state/server", () => ({
  describeOutdatedServer: "describe",
  updateOutdatedServer: "update",
  serverEnvironment: { updateStateAtom: () => "update-state" },
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: string) => (command === "describe" ? mocks.describe : mocks.update),
}));
// The release check atom stays real, so a check started from the section reaches both mocks.
vi.mock("@effect/atom-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@effect/atom-react")>()),
  useAtomValue: () => ({ status: "idle" }),
}));
vi.mock("../../fd/updates", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../fd/updates")>()),
  findEnvironmentUpdate: mocks.findEnvironmentUpdate,
}));

import { environmentUpdatesNotice } from "../../fd/updates";
import { OutdatedServerUpdateSection } from "./OutdatedServerUpdateSection";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  root = createRoot(container);
  mocks.describe.mockReset();
  mocks.update.mockReset();
  mocks.findEnvironmentUpdate.mockReset();
  mocks.describe.mockResolvedValue(AsyncResult.success({ serverVersion: "0.0.1" }));
  mocks.findEnvironmentUpdate.mockResolvedValue("0.0.2");
});

afterEach(() => {
  act(() => root.unmount());
});

function renderSection() {
  act(() =>
    root.render(
      <OutdatedServerUpdateSection environmentId={EnvironmentId.make("desktop")} label="Desktop" />,
    ),
  );
}

describe("OutdatedServerUpdateSection", () => {
  it("explains how Foredeck is updated as plain text instead of offering a check", () => {
    renderSection();

    expect(container.textContent).toContain("Update required");
    expect(container.textContent).toContain(
      "This app needs a newer version of Foredeck on this machine.",
    );
    const notice = [...container.querySelectorAll("p")].find(
      (text) => text.textContent === environmentUpdatesNotice(),
    );
    expect(notice?.className).toBe("text-sm text-foreground-muted");
    expect(notice?.getAttribute("role")).toBeNull();
    expect(container.querySelector("[role=alert]")).toBeNull();
    expect(container.querySelectorAll("button")).toHaveLength(0);
    expect(container.textContent).not.toContain("Check for updates");
  });

  it("runs neither the server description nor the release lookup", async () => {
    renderSection();
    for (const control of container.querySelectorAll("button")) {
      await act(async () => control.click());
    }

    expect(mocks.describe).not.toHaveBeenCalled();
    expect(mocks.findEnvironmentUpdate).not.toHaveBeenCalled();
  });
});

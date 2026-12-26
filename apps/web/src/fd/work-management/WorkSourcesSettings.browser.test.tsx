import appCss from "~/index.css?inline";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { type WorkSource, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";

const mocks = vi.hoisted(() => ({ sources: [] as Array<unknown> }));

vi.mock("@t3tools/client-runtime/fd/work-management", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@t3tools/client-runtime/fd/work-management")>()),
  workSupport: () => ({
    sourceKinds: ["markdown"],
    closeOnMergeKinds: new Set<string>(),
    features: new Set<string>(),
  }),
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({ data: { sources: mocks.sources }, error: null, isPending: false }),
}));
vi.mock("../../state/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/environments")>()),
  useConnectedEnvironmentIds: () => ["env-a"],
}));
vi.mock("~/hooks/useSettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/hooks/useSettings")>()),
  usePrimarySettingsAvailable: () => true,
}));
vi.mock("../../state/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/session")>()),
  useEnvironmentScope: () => true,
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("./state", () => ({
  useWorkWritable: () => true,
  workCommands: { saveSource: "saveSource", testSource: "testSource" },
  workEnvironment: { sources: () => null, workflow: () => null },
}));

import { WorkSourcesSettings } from "./WorkSourcesSettings";

const appStyles = () => {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  return { [Symbol.dispose]: () => style.remove() };
};

const project = {
  id: ProjectId.make("project-a"),
  environmentId: EnvironmentId.make("env-a"),
} as unknown as EnvironmentProject;
const markdownSource = (itemTemplate: string) =>
  ({
    sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
    projectId: project.id,
    kind: "markdown",
    identity: ".foredeck/work",
    label: "Tasks",
    config: { kind: "markdown", directory: ".foredeck/work", itemTemplate },
    state: "active",
    version: 1,
    credential: { configured: false },
    capabilities: { fields: [] },
    health: { status: "ok" },
    updatedAt: "2026-12-11T00:00:00.000Z",
  }) as unknown as WorkSource;
const lines = (count: number) =>
  Array.from({ length: count }, (_, index) => `## Line ${index + 1}`).join("\n");

const templateField = () => {
  const field = document.querySelector<HTMLTextAreaElement>('[data-slot="textarea"]');
  expect(field, "the Item template field").not.toBeNull();
  return field!;
};

describe("WorkSourcesSettings item template", () => {
  it("shows a 30-line template at its full height, with nothing to scroll inside", async () => {
    await page.viewport(1280, 1000);
    using _styles = appStyles();
    mocks.sources = [markdownSource(lines(30))];
    await using _screen = await render(
      <WorkSourcesSettings project={project} serverConfig={null} environmentLabel="Local" />,
    );

    const field = templateField();
    const lineHeight = Number.parseFloat(getComputedStyle(field).lineHeight);
    expect(field.scrollHeight).toBeLessThanOrEqual(field.clientHeight);
    expect(field.clientHeight).toBeGreaterThanOrEqual(30 * lineHeight);
    expect(getComputedStyle(field).overflowY).toBe("hidden");
  });

  it("caps a template taller than the window and scrolls it inside only once focused", async () => {
    await page.viewport(1280, 1000);
    using _styles = appStyles();
    mocks.sources = [markdownSource(lines(200))];
    await using _screen = await render(
      <WorkSourcesSettings project={project} serverConfig={null} environmentLabel="Local" />,
    );

    const field = templateField();
    expect(field.clientHeight).toBeLessThan(window.innerHeight);
    expect(field.scrollHeight).toBeGreaterThan(field.clientHeight);
    expect(getComputedStyle(field).overflowY).toBe("hidden");

    field.focus();
    expect(getComputedStyle(field).overflowY).toBe("auto");
  });
});

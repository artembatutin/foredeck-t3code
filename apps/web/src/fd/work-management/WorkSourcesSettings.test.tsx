import { createElement, type ReactNode } from "react";
import {
  act,
  create,
  type ReactTestRenderer,
  type ReactTestRendererJSON,
  type ReactTestRendererNode,
} from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { type WorkSource, WorkSourceId } from "@t3tools/contracts/fd/work-management";

const mocks = vi.hoisted(() => ({ sources: [] as Array<unknown> }));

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
vi.mock("@t3tools/client-runtime/fd/work-management", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@t3tools/client-runtime/fd/work-management")>()),
  workSupport: () => ({
    sourceKinds: ["markdown"],
    closeOnMergeKinds: new Set(),
    features: new Set(),
  }),
}));
vi.mock("../../components/settings/SecretInput", () => ({ SecretInput: () => null }));
vi.mock("~/hooks/useSettings", () => ({
  useClientSettings: (select: (settings: { timestampFormat: string }) => unknown) =>
    select({ timestampFormat: "24-hour" }),
}));
vi.mock("../../components/settings/settingsLayout", () => {
  const passthrough = ({ children }: { children?: ReactNode }) => children ?? null;
  const SettingsRow = ({
    title,
    status,
    children,
  }: {
    title?: ReactNode;
    status?: ReactNode;
    children?: ReactNode;
  }) => createElement("div", null, title, status, children);
  return { SettingsRow, SettingsSection: passthrough };
});
vi.mock("../../components/ui/alert", () => {
  const passthrough = ({ children }: { children?: ReactNode }) => children ?? null;
  return { Alert: passthrough, AlertDescription: passthrough };
});
vi.mock("../../components/ui/badge", () => ({
  Badge: ({ children }: { children?: ReactNode }) => createElement("span", null, children),
}));
vi.mock("../../components/ui/button", () => ({
  Button: (props: object) => createElement("button", props),
}));
vi.mock("../../components/ui/input", () => ({
  Input: (props: object) => createElement("input", props),
}));
vi.mock("../../components/ui/menu", () => {
  const passthrough = ({ children }: { children?: ReactNode }) => children ?? null;
  return {
    Menu: passthrough,
    MenuItem: passthrough,
    MenuPopup: passthrough,
    MenuTrigger: passthrough,
  };
});
vi.mock("../../components/ui/select", () => {
  const passthrough = ({ children }: { children?: ReactNode }) => children ?? null;
  return {
    Select: passthrough,
    SelectItem: passthrough,
    SelectPopup: passthrough,
    SelectTrigger: passthrough,
    SelectValue: passthrough,
  };
});
vi.mock("../../components/ui/switch", () => ({ Switch: () => null }));
vi.mock("../../components/ui/textarea", () => ({
  Textarea: (props: object) => createElement("textarea", props),
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({ data: { sources: mocks.sources }, error: null, isPending: false }),
}));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => true }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("./MarkdownStatusesField", () => ({
  MarkdownStatusesField: () => createElement("div", { "data-statuses": true }),
}));
vi.mock("./shared", () => ({
  SOURCE_KIND_LABELS: {},
  WorkRepairNotice: () => null,
  workCommandError: () => "failed",
}));
vi.mock("./state", () => ({
  useWorkWritable: () => true,
  workCommands: {},
  workEnvironment: { sources: () => null },
}));

import { WorkSourcesSettings } from "./WorkSourcesSettings";

const project = {
  id: ProjectId.make("project-a"),
  environmentId: EnvironmentId.make("env-a"),
} as unknown as EnvironmentProject;
const markdownSource = (version: number) =>
  ({
    sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
    projectId: project.id,
    kind: "markdown",
    identity: ".foredeck/work",
    label: "Tasks",
    config: { kind: "markdown", directory: ".foredeck/work", autoStart: true },
    state: "active",
    version,
    credential: { configured: false },
    capabilities: { fields: [] },
    health: { status: "ok" },
    updatedAt: "2026-12-11T00:00:00.000Z",
  }) as unknown as WorkSource;

let views: Array<ReactTestRenderer> = [];
afterEach(() => {
  for (const view of views) act(() => view.unmount());
  views = [];
});

const element = () => (
  <WorkSourcesSettings project={project} serverConfig={null} environmentLabel="Local" />
);
// The host tree, not the fiber tree: a child React loses track of stays drawn there.
const drawn = (view: ReactTestRenderer, matches: (node: ReactTestRendererJSON) => boolean) => {
  const found: Array<ReactTestRendererJSON> = [];
  const walk = (node: ReactTestRendererNode | ReadonlyArray<ReactTestRendererNode> | null) => {
    if (node === null || typeof node === "string") return;
    if (Array.isArray(node)) return node.forEach(walk);
    const json = node as ReactTestRendererJSON;
    if (matches(json)) found.push(json);
    json.children?.forEach(walk);
  };
  walk(view.toJSON());
  return found;
};
const templates = (view: ReactTestRenderer) => drawn(view, (node) => node.type === "textarea");
const statusFields = (view: ReactTestRenderer) =>
  drawn(view, (node) => node.props["data-statuses"] === true);

describe("WorkSourcesSettings", () => {
  it("renders a Markdown source's fields once after each save bumps its version", async () => {
    mocks.sources = [markdownSource(1)];
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(element());
    });
    views.push(view);
    expect(templates(view)).toHaveLength(1);
    expect(statusFields(view)).toHaveLength(1);

    for (const version of [2, 3]) {
      mocks.sources = [markdownSource(version)];
      await act(async () => {
        view.update(element());
      });
      expect(templates(view)).toHaveLength(1);
      expect(statusFields(view)).toHaveLength(1);
    }
  });

  it("starts the Item template field over from the saved source after a save", async () => {
    mocks.sources = [markdownSource(1)];
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(element());
    });
    views.push(view);
    await act(async () => {
      view.root.findByType("textarea").props.onChange({ target: { value: "unsaved" } });
    });
    expect(templates(view)[0]!.props.value).toBe("unsaved");

    const saved = markdownSource(2);
    mocks.sources = [{ ...saved, config: { ...saved.config, itemTemplate: "## Steps" } }];
    await act(async () => {
      view.update(element());
    });
    expect(templates(view).map((field) => field.props.value)).toEqual(["## Steps"]);
  });

  it("says what a source that needs attention needs, then the server's message", async () => {
    mocks.sources = [
      {
        ...markdownSource(1),
        health: { status: "auth_required", message: "The token was revoked." },
      },
    ];
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(element());
    });
    views.push(view);
    const text = JSON.stringify(view.toJSON());
    expect(text).toContain("Needs attention");
    expect(text).toMatch(/Tasks.*needs a token.*·.*The token was revoked\./);
    expect(text).not.toContain("auth required");
  });
});

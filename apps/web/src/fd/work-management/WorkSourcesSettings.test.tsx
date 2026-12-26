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
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  type WorkSource,
  type WorkSourceSaveInput,
  WorkSourceId,
  type WorkWorkflowStatus,
  workSourceBoardColumns,
} from "@t3tools/contracts/fd/work-management";
import { workBoardColumns, workBoardLayout } from "@t3tools/client-runtime/fd/work-management";

const mocks = vi.hoisted(() => ({
  sources: [] as Array<unknown>,
  features: new Set<string>(),
  closeOnMergeKinds: new Set<string>(),
  connected: ["env-a"] as ReadonlyArray<string>,
  workflow: [] as ReadonlyArray<unknown>,
  sourcesRead: { error: null as string | null, isPending: false, refresh: vi.fn() },
  save: vi.fn(),
}));

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  const sourceGT = await (await import("gt-react/testing")).getGT();
  const passthrough = ({ children }: { children?: unknown }) => children ?? null;
  return {
    ...gt,
    useGT: () => sourceGT,
    useMessages: () => gt.mSource,
    T: passthrough,
    Var: passthrough,
  };
});
vi.mock("@t3tools/client-runtime/fd/work-management", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@t3tools/client-runtime/fd/work-management")>()),
  workSupport: () => ({
    sourceKinds: ["markdown"],
    closeOnMergeKinds: mocks.closeOnMergeKinds,
    features: mocks.features,
  }),
}));
vi.mock("../../components/settings/SecretInput", () => ({ SecretInput: () => null }));
vi.mock("~/hooks/useSettings", () => ({
  useClientSettings: (select: (settings: { timestampFormat: string }) => unknown) =>
    select({ timestampFormat: "24-hour" }),
}));
vi.mock("../../components/settings/settingsLayout", () => {
  const SettingsRow = ({
    title,
    status,
    children,
  }: {
    title?: ReactNode;
    status?: ReactNode;
    children?: ReactNode;
  }) => createElement("div", null, title, status, children);
  const SettingsSection = ({ title, children }: { title?: ReactNode; children?: ReactNode }) =>
    createElement("section", null, createElement("h2", null, title), children);
  return { SettingsRow, SettingsSection };
});
vi.mock("../../components/ui/alert", () => {
  const passthrough = ({ children }: { children?: ReactNode }) => children ?? null;
  return { Alert: passthrough, AlertAction: passthrough, AlertDescription: passthrough };
});
vi.mock("../../components/ui/badge", () => ({
  Badge: ({ children }: { children?: ReactNode }) => createElement("span", null, children),
}));
vi.mock("../../components/ui/button", () => ({
  Button: (props: object) => createElement("button", props),
}));
vi.mock("../../components/ui/checkbox", () => ({
  Checkbox: ({
    checked,
    onCheckedChange,
  }: {
    checked: boolean;
    onCheckedChange: (checked: boolean) => void;
  }) =>
    createElement("input", {
      type: "checkbox",
      checked,
      onChange: () => onCheckedChange(!checked),
    }),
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
vi.mock("../../components/ui/switch", () => ({
  Switch: ({
    checked,
    onCheckedChange,
    "aria-labelledby": labelledBy,
  }: {
    checked: boolean;
    onCheckedChange: (checked: boolean) => void;
    "aria-labelledby"?: string;
  }) =>
    createElement("button", {
      role: "switch",
      "aria-checked": checked,
      "aria-labelledby": labelledBy,
      onClick: () => onCheckedChange(!checked),
    }),
}));
vi.mock("../../components/ui/textarea", () => ({
  Textarea: (props: object) => createElement("textarea", props),
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (atom: { readonly workflowOf?: string } | null) =>
    atom?.workflowOf === undefined
      ? { data: { sources: mocks.sources }, ...mocks.sourcesRead }
      : { data: { statuses: mocks.workflow }, error: null, isPending: false },
}));
vi.mock("../../state/environments", () => ({
  useConnectedEnvironmentIds: () => mocks.connected,
}));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => true }));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: string) => (command === "saveSource" ? mocks.save : vi.fn()),
}));
vi.mock("./MarkdownStatusesField", () => ({
  MarkdownStatusesField: ({ drafts, onChange }: { drafts?: unknown; onChange?: unknown }) =>
    createElement("div", { "data-statuses": true, drafts, onChange }),
}));
vi.mock("./shared", () => ({
  SOURCE_KIND_LABELS: {},
  WorkRepairNotice: () => null,
  workCommandError: () => "failed",
}));
vi.mock("./state", () => ({
  useWorkWritable: () => true,
  workCommands: { saveSource: "saveSource" },
  workEnvironment: {
    sources: () => null,
    workflow: ({ input }: { input: { sourceId: string } }) => ({ workflowOf: input.sourceId }),
  },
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
const textOf = (node: ReactTestRendererNode): string =>
  typeof node === "string" ? node : (node.children ?? []).map(textOf).join("");
const buttonsNamed = (view: ReactTestRenderer, name: string) =>
  drawn(view, (node) => node.type === "button" && textOf(node) === name);
const savedInput = (call = 0) =>
  (mocks.save.mock.calls[call]![0] as { input: WorkSourceSaveInput }).input;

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

  describe("a failed read of the sources", () => {
    afterEach(() => {
      mocks.sourcesRead = { error: null, isPending: false, refresh: vi.fn() };
    });
    const render = async () => {
      let view!: ReactTestRenderer;
      await act(async () => {
        view = create(element());
      });
      views.push(view);
      return view;
    };

    it("shows the error with Retry, which reads the sources again", async () => {
      mocks.sources = [markdownSource(1)];
      mocks.sourcesRead.error = "The environment is unreachable.";
      const view = await render();
      expect(JSON.stringify(view.toJSON())).toContain("The environment is unreachable.");
      expect(templates(view)).toHaveLength(1);
      const [retry] = buttonsNamed(view, "Retry");
      expect(retry).toBeDefined();
      await act(async () => {
        retry!.props.onClick();
      });
      expect(mocks.sourcesRead.refresh).toHaveBeenCalledTimes(1);
    });

    it("greys Retry while the read runs", async () => {
      mocks.sources = [];
      mocks.sourcesRead.error = "The environment is unreachable.";
      mocks.sourcesRead.isPending = true;
      const view = await render();
      expect(buttonsNamed(view, "Retry").map((button) => button.props.disabled)).toEqual([true]);
    });

    it("offers no Retry when the read did not fail", async () => {
      mocks.sources = [markdownSource(1)];
      const view = await render();
      expect(buttonsNamed(view, "Retry")).toEqual([]);
    });
  });

  describe("one Save for the whole card", () => {
    afterEach(() => {
      mocks.features.clear();
      mocks.workflow = [];
      mocks.save.mockReset();
    });
    const render = async () => {
      let view!: ReactTestRenderer;
      await act(async () => {
        view = create(element());
      });
      views.push(view);
      return view;
    };

    it("offers a Markdown source's Mark as in progress on start, saved with Save", async () => {
      mocks.sources = [markdownSource(1)];
      mocks.save.mockResolvedValue({ _tag: "Success", value: markdownSource(2) });
      const view = await render();
      expect(JSON.stringify(view.toJSON())).toContain("Mark as in progress on start");
      const switches = drawn(view, (node) => node.props.role === "switch");
      expect(switches.map((node) => node.props["aria-checked"])).toEqual([true]);

      await act(async () => switches[0]!.props.onClick());
      expect(mocks.save).not.toHaveBeenCalled();
      await act(async () => buttonsNamed(view, "Save")[0]!.props.onClick());

      expect(mocks.save).toHaveBeenCalledTimes(1);
      expect(savedInput().config).toMatchObject({ kind: "markdown", autoStart: false });
      expect(savedInput().expectedVersion).toBe(1);
    });

    it("has one Save at the card's foot, enabled once a field changed", async () => {
      mocks.features.add("sources.board-columns").add("sources.workflow");
      mocks.workflow = [
        { id: "todo", name: "To do", status: "todo" },
        { id: "in_review", name: "In review", status: "in_progress" },
        { id: "in_progress", name: "In progress", status: "in_progress" },
        { id: "done", name: "Done", status: "done" },
        { id: "cancelled", name: "Cancelled", status: "cancelled" },
      ];
      mocks.sources = [markdownSource(1)];
      const view = await render();
      const saves = drawn(view, (node) => node.type === "button" && /^Sav/.test(textOf(node)));
      expect(saves.map(textOf)).toEqual(["Save"]);
      const buttons = drawn(view, (node) => node.type === "button");
      expect(textOf(buttons.at(-1)!)).toBe("Save");
      expect(saves[0]!.props.disabled).toBe(true);

      await act(async () => templates(view)[0]!.props.onChange({ target: { value: "## Steps" } }));
      expect(buttonsNamed(view, "Save")[0]!.props.disabled).toBe(false);
    });

    it("sends the template and the statuses changed together in one save", async () => {
      mocks.sources = [markdownSource(1)];
      mocks.save.mockResolvedValue({ _tag: "Success", value: markdownSource(2) });
      const view = await render();
      await act(async () => templates(view)[0]!.props.onChange({ target: { value: "## Steps" } }));
      const statuses = statusFields(view)[0]!;
      const drafts = statuses.props.drafts as ReadonlyArray<{ key: string }>;
      await act(async () =>
        statuses.props.onChange([
          ...drafts,
          { key: "new", id: "in_review", name: "In review", status: "in_progress" },
        ]),
      );
      await act(async () => buttonsNamed(view, "Save")[0]!.props.onClick());

      expect(mocks.save).toHaveBeenCalledTimes(1);
      const { config } = savedInput();
      expect(config).toMatchObject({ kind: "markdown", itemTemplate: "## Steps" });
      expect(
        config.kind === "markdown" ? config.statuses?.map((status) => status.id) : null,
      ).toEqual(["todo", "in_progress", "done", "cancelled", "in_review"]);
    });

    it("says Saving while the save runs and a quiet Saved once it is done", async () => {
      mocks.sources = [markdownSource(1)];
      let finish!: (value: unknown) => void;
      mocks.save.mockReturnValue(new Promise((resolve) => (finish = resolve)));
      const view = await render();
      await act(async () => templates(view)[0]!.props.onChange({ target: { value: "## Steps" } }));
      await act(async () => void buttonsNamed(view, "Save")[0]!.props.onClick());
      expect(buttonsNamed(view, "Saving…")).toHaveLength(1);

      const saved = markdownSource(2);
      await act(async () => finish({ _tag: "Success", value: saved }));
      mocks.sources = [{ ...saved, config: { ...saved.config, itemTemplate: "## Steps" } }];
      await act(async () => {
        view.update(element());
      });
      expect(drawn(view, (node) => node.props.role === "status").map(textOf)).toEqual(["Saved"]);
      expect(buttonsNamed(view, "Save")[0]!.props.disabled).toBe(true);
    });
  });

  describe("Board columns", () => {
    const workflow: ReadonlyArray<WorkWorkflowStatus> = [
      { id: "todo", name: "To do", status: "todo" },
      { id: "triage", name: "Triage", status: "todo" },
      { id: "in_progress", name: "In progress", status: "in_progress" },
      { id: "in_review", name: "In review", status: "in_progress" },
      { id: "done", name: "Done", status: "done" },
      { id: "cancelled", name: "Cancelled", status: "cancelled" },
    ];
    const rows = (view: ReactTestRenderer) =>
      view.root
        .findAll((node) => node.type === "ol")
        .flatMap((list) => list.findAll((node) => node.type === "li", { deep: false }));
    const labelled = (view: ReactTestRenderer, label: string) =>
      view.root.find((node) => node.type === "button" && node.props["aria-label"] === label);
    const render = async () => {
      let view!: ReactTestRenderer;
      await act(async () => {
        view = create(element());
      });
      views.push(view);
      return view;
    };
    afterEach(() => {
      mocks.features.clear();
      mocks.workflow = [];
      mocks.save.mockReset();
    });

    it("lists every status until a choice is saved, and saves the ones kept in their order", async () => {
      mocks.features.add("sources.board-columns").add("sources.workflow");
      mocks.workflow = workflow;
      mocks.sources = [markdownSource(1)];
      mocks.save.mockResolvedValue({ _tag: "Success", value: markdownSource(2) });
      const view = await render();
      expect(JSON.stringify(view.toJSON())).toContain("Board columns");
      expect(rows(view)).toHaveLength(workflow.length);

      for (const name of ["Triage", "In review", "Cancelled"]) {
        await act(async () => labelled(view, `Hide the ${name} column`).props.onClick());
      }
      for (let step = 0; step < 2; step += 1) {
        await act(async () => labelled(view, "Move the Done column up").props.onClick());
      }
      await act(async () => buttonsNamed(view, "Save")[0]!.props.onClick());

      expect(mocks.save).toHaveBeenCalledTimes(1);
      const { input } = mocks.save.mock.calls[0]![0] as { input: WorkSourceSaveInput };
      expect(workSourceBoardColumns(input.config)).toEqual(["done", "todo", "in_progress"]);

      // The board of the source as saved shows those columns in that order, empty ones included.
      const layout = workBoardLayout(
        workBoardColumns([
          {
            sourceId: input.sourceId!,
            statuses: workflow,
            shown: workSourceBoardColumns(input.config),
          },
        ]),
        [],
        (entry: never) => entry,
      );
      expect(layout.map(({ column }) => column.name)).toEqual(["Done", "To do", "In progress"]);
    });

    it("offers the Factory pickup status only where the server keeps it", async () => {
      mocks.features.add("sources.board-columns").add("sources.workflow");
      mocks.workflow = workflow;
      mocks.sources = [markdownSource(1)];
      const without = await render();
      expect(JSON.stringify(without.toJSON())).not.toContain("Factory picks up items in");
      mocks.features.add("sources.pickup-status");
      const offered = await render();
      expect(JSON.stringify(offered.toJSON())).toContain("Factory picks up items in");
    });

    it("is not offered by a server that cannot keep the choice", async () => {
      mocks.features.add("sources.workflow");
      mocks.workflow = workflow;
      mocks.sources = [markdownSource(1)];
      const view = await render();
      expect(JSON.stringify(view.toJSON())).not.toContain("Board columns");
      expect(rows(view)).toHaveLength(0);
    });
  });
  describe("the close-on-merge switch", () => {
    afterEach(() => mocks.closeOnMergeKinds.clear());

    it("sits after its label, which names it", async () => {
      mocks.closeOnMergeKinds.add("markdown");
      const source = markdownSource(1);
      mocks.sources = [{ ...source, capabilities: { fields: [], closeOnMerge: true } }];
      let view!: ReactTestRenderer;
      await act(async () => {
        view = create(element());
      });
      views.push(view);
      const order = drawn(view, () => true);
      const label = order.find(
        (node) => textOf(node) === "Close the item when its pull request merges",
      );
      expect(label).toBeDefined();
      const named = order.filter(
        (node) =>
          node.props.role === "switch" &&
          label!.props.id !== undefined &&
          node.props["aria-labelledby"] === label!.props.id,
      );
      expect(named).toHaveLength(1);
      expect(order.indexOf(label!)).toBeLessThan(order.indexOf(named[0]!));
    });
  });

  describe("the section title", () => {
    afterEach(() => {
      mocks.connected = ["env-a"];
    });
    const title = async () => {
      mocks.sources = [];
      let view!: ReactTestRenderer;
      await act(async () => {
        view = create(element());
      });
      views.push(view);
      return drawn(view, (node) => node.type === "h2").map(textOf);
    };

    it("leaves the environment out with one environment connected", async () => {
      mocks.connected = ["env-a"];
      expect(await title()).toEqual(["Work sources"]);
    });

    it("names the environment with several connected", async () => {
      mocks.connected = ["env-a", "env-b"];
      expect(await title()).toEqual(["Work sources · Local"]);
    });
  });
});

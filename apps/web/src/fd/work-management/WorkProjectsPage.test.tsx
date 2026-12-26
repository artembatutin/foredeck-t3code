import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { cloneElement, createElement, type ReactElement, type ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

interface FakeSource {
  readonly sourceId: string;
  readonly kind: "markdown" | "jira";
  readonly label: string;
  readonly health: { readonly status: "ok" };
}

/** Each project's sources and how many of its open items need you, keyed by project id. */
const fixture = vi.hoisted(() => ({
  sources: new Map<string, ReadonlyArray<FakeSource>>(),
  needsYou: new Map<string, number>(),
  toDo: new Map<string, number>(),
  atoms: new Map<string, unknown>(),
  /** The live refresh each mounted row registered, by its view key. */
  liveRefresh: new Map<string, (() => unknown) | null>(),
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
  workOpenItemsSupported: () => true,
  workItemSignal: () => null,
  workWaitingLink: () => null,
  workBreakdownThread: () => null,
  workBreakdownProposalOf: () => null,
  workRowSignal: () => null,
  // The items below carry the group their list would put them under.
  workListGroup: (item: { readonly group: string }) => item.group,
}));
vi.mock("./state", () => ({
  useWorkSupport: () => new Map(),
  workEnvironment: {
    sources: ({ input }: { input: { projectId: string } }) => ({
      sources: fixture.sources.get(input.projectId) ?? [],
    }),
    links: () => ({ links: [] }),
    projectOpenItems: ({ sourceIds }: { sourceIds: ReadonlyArray<string> }) => {
      const key = `open:${sourceIds.join(",")}`;
      if (!fixture.atoms.has(key)) {
        const projectId = sourceIds[0]!.replace(/^source-/, "");
        const items = [
          ...Array.from({ length: fixture.needsYou.get(projectId) ?? 0 }, () => "needs-you"),
          ...Array.from({ length: fixture.toDo.get(projectId) ?? 0 }, () => "not-started"),
        ].map((group, index) => ({
          ref: { sourceId: sourceIds[0], itemId: `item-${index}` },
          group,
        }));
        fixture.atoms.set(key, Atom.make({ items, more: false, waiting: false }));
      }
      return fixture.atoms.get(key);
    },
    breakdownProposals: () => {
      if (!fixture.atoms.has("proposals")) fixture.atoms.set("proposals", Atom.make(new Map()));
      return fixture.atoms.get("proposals");
    },
  },
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (query: unknown) => ({ data: query ?? null }),
}));
vi.mock("../../state/entities", () => ({ useQuietThreadShells: () => [] }));
vi.mock("../../state/environments", () => ({ useEnvironments: () => ({ environments: [] }) }));
vi.mock("../../hooks/useLiveRefresh", () => ({
  useLiveRefresh: (refresh: (() => unknown) | null, options: { key: string }) => {
    fixture.liveRefresh.set(options.key, refresh);
  },
}));
vi.mock("./useEscapeToGoBack", () => ({ useEscapeToGoBack: () => undefined }));
vi.mock("../../env", () => ({ isElectron: false }));
vi.mock("./WorkSourceHealth", () => ({ WorkSourceHealthSentence: () => null }));
vi.mock("./shared", () => ({
  SOURCE_KIND_LABELS: { markdown: "Markdown", jira: "Jira" },
  WorkSourceGlyph: () => null,
}));
vi.mock("../../components/WorkspaceBreadcrumb", () => ({
  WorkspaceBreadcrumb: ({ children }: { children?: ReactNode }) => children ?? null,
  WorkspaceBreadcrumbItem: ({ children }: { children?: ReactNode }) => children ?? null,
}));
vi.mock("../../components/WorkspacePageContainer", () => ({
  WorkspacePageContainer: ({ children }: { children?: ReactNode }) => children ?? null,
}));
vi.mock("../../components/WorkspacePageHeader", () => ({
  WorkspacePageHeader: () => null,
}));
vi.mock("../../components/ui/sidebar", () => ({
  SidebarInset: ({ children }: { children?: ReactNode }) => children ?? null,
}));
vi.mock("../../components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children?: ReactNode }) => children ?? null,
  TooltipTrigger: ({ render, children }: { render: ReactElement; children?: ReactNode }) =>
    cloneElement(render, {}, children),
  TooltipPopup: ({ children }: { children?: ReactNode }) =>
    createElement("span", { "data-tooltip": "" }, children),
}));
vi.mock("../list-rows", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../list-rows")>()),
  FdListRow: ({ title, signals, status, meta }: Record<string, ReactNode>) =>
    createElement("button", { type: "button" }, title, signals, status, meta),
}));

const { WorkProjectsPage } = await import("./WorkProjectsPage");

const environmentId = EnvironmentId.make("env-a");
const project = (
  name: string,
  options: { needsYou?: number; toDo?: number; sources?: boolean } = {},
) => {
  const id = name.toLowerCase();
  fixture.sources.set(
    id,
    options.sources === false
      ? []
      : [{ sourceId: `source-${id}`, kind: "markdown", label: "", health: { status: "ok" } }],
  );
  fixture.needsYou.set(id, options.needsYou ?? 0);
  fixture.toDo.set(id, options.toDo ?? 0);
  return { environmentId, id: ProjectId.make(id), title: name };
};

let view: ReactTestRenderer | undefined;
let registry = AtomRegistry.make();
afterEach(() => {
  act(() => view?.unmount());
  view = undefined;
  registry.dispose();
  registry = AtomRegistry.make();
  fixture.sources.clear();
  fixture.needsYou.clear();
  fixture.toDo.clear();
  fixture.atoms.clear();
  fixture.liveRefresh.clear();
});

const render = (projects: ReadonlyArray<ReturnType<typeof project>>) => {
  act(() => {
    view = create(
      <RegistryContext.Provider value={registry}>
        <WorkProjectsPage projects={projects} onOpen={() => undefined} />
      </RegistryContext.Provider>,
    );
  });
  return view!.root;
};

/** The text a sighted reader sees: hidden and screen-reader-only subtrees left out. */
const visibleText = (node: ReactTestInstance): string =>
  node.props.hidden === true || String(node.props.className ?? "").includes("sr-only")
    ? ""
    : node.children
        .map((child) => (typeof child === "string" ? child : visibleText(child)))
        .join("");

const listOf = (root: ReactTestInstance, label: string) =>
  root.find((node) => node.props.role === "list" && node.props["aria-label"] === label);
const rowNames = (list: ReactTestInstance) =>
  list
    .findAll((node) => node.props.role === "listitem")
    .map((row) => row.props["data-work-project"].replace("env-a:", ""));

describe("WorkProjectsPage", () => {
  it("puts the projects that need you first, most first, then the rest by name", () => {
    const root = render([
      project("Zeta"),
      project("Gamma", { needsYou: 2 }),
      project("Delta"),
      project("Alpha", { needsYou: 5 }),
      project("Beta", { needsYou: 2 }),
    ]);
    expect(rowNames(listOf(root, "Projects"))).toEqual(["alpha", "beta", "gamma", "delta", "zeta"]);
  });

  it("names each count column once in a header, and rows show numbers only", () => {
    const root = render([project("Alpha", { needsYou: 5 }), project("Beta")]);
    for (const row of listOf(root, "Projects").findAll((n) => n.props.role === "listitem")) {
      expect(visibleText(row)).not.toContain("Needs you");
      expect(visibleText(row)).not.toContain("In progress");
      expect(visibleText(row)).not.toContain("To do");
    }
    const header = root.find((node) => node.props["data-work-counts-header"] !== undefined);
    expect(visibleText(header)).toBe("Needs youIn progressTo do");
  });

  const cell = (root: ReactTestInstance, key: string) =>
    root.find((node) => node.props["data-work-count"] === key && node.type === "span");

  it("leaves a zero cell empty and keeps Needs you above zero emphasised", () => {
    const root = render([project("Alpha", { needsYou: 5 })]);
    const row = root.find((node) => node.props.role === "listitem");
    expect(visibleText(row)).not.toContain("0");
    expect(visibleText(row)).not.toContain("–");
    expect(visibleText(cell(root, "needsYou"))).toBe("5");
    expect(cell(root, "needsYou").props.className).toContain("font-medium");
    expect(visibleText(cell(root, "inProgress"))).toBe("");
    expect(visibleText(cell(root, "toDo"))).toBe("");
  });

  it("reads Nothing open across the count cells of a project with no open item", () => {
    const root = render([project("Alpha")]);
    const row = root.find((node) => node.props.role === "listitem");
    expect(visibleText(row)).not.toContain("–");
    const counts = row.find((node) => node.props["data-work-counts"] !== undefined);
    expect(visibleText(counts)).toBe("Nothing open");
    expect(counts.props.className).toContain("text-muted-foreground");
  });

  it("empties the To do cell when a source update closes the project's last item", () => {
    const root = render([project("Alpha", { toDo: 1 })]);
    expect(visibleText(cell(root, "toDo"))).toBe("1");
    const open = fixture.atoms.get("open:source-alpha") as Atom.Writable<unknown>;
    // The source's read answers again, as a refresh epoch moved by a source update makes it.
    act(() => registry.set(open, { items: [], more: false, waiting: false }));
    const row = root.find((node) => node.props.role === "listitem");
    expect(root.findAll((node) => node.props["data-work-count"] === "toDo")).toEqual([]);
    expect(visibleText(row)).toContain("Nothing open");
    expect(visibleText(row)).not.toContain("1");
  });

  it("re-reads a project's counts on the list's live refresh", () => {
    render([project("Alpha", { toDo: 1 }), project("Bare", { sources: false })]);
    expect(fixture.liveRefresh.get("work-projects:env-a:alpha")).toBeTypeOf("function");
    expect(fixture.liveRefresh.get("work-projects:env-a:bare")).toBeNull();
  });

  it("folds the projects without Work sources under one closed last line", () => {
    const root = render([
      project("Alpha", { needsYou: 1 }),
      project("Bare", { sources: false }),
      project("Empty", { sources: false }),
    ]);
    expect(rowNames(listOf(root, "Projects"))).toEqual(["alpha"]);
    const fold = root.find(
      (node) => node.type === "button" && node.props["aria-expanded"] !== undefined,
    );
    expect(visibleText(fold)).toBe("2 projects without Work sources");
    expect(fold.props["aria-expanded"]).toBe(false);
    const folded = listOf(root, "Projects without Work sources");
    expect(rowNames(folded)).toEqual(["bare", "empty"]);
    expect(visibleText(root)).not.toContain("Bare");
    act(() => fold.props.onClick());
    expect(visibleText(root)).toContain("Bare");
  });

  it("names a source glyph by its kind, for screen readers and in its tooltip", () => {
    const root = render([project("Alpha")]);
    const glyph = root.find((node) => node.props.role === "img");
    expect(glyph.props["aria-label"]).toBe("Markdown");
    expect(visibleText(root.find((node) => node.props["data-tooltip"] !== undefined))).toBe(
      "Markdown",
    );
  });
});

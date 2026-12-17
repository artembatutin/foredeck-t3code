import {
  factorySettingsDraft,
  type FactorySettingsDraft,
  factorySettingsSave,
  factoryStageStrip,
} from "@t3tools/client-runtime/fd/factory";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { FactoryProjectSettings } from "@t3tools/contracts/fd/factory";
import * as Schema from "effect/Schema";
import type { ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { describe, expect, it, vi } from "vite-plus/test";

import { PipelineEditor } from "./PipelineEditor";

const catalogs = import.meta.glob<Record<string, unknown>>("../../i18n/translations/*.json", {
  eager: true,
  import: "default",
});
const catalogOf = (locale: string) => catalogs[`../../i18n/translations/${locale}.json`] ?? {};
const ENGLISH = catalogOf("en");
const LOCALES = Object.fromEntries(
  ["de", "es", "fr", "ja", "ko", "pl", "pt-BR", "ru", "sv", "zh"].map((locale) => [
    locale,
    catalogOf(locale),
  ]),
);

// GT is initialized only in the browser; this resolves its hooks to English like `m()` does.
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
  Button: (props: object) => <button {...props} />,
}));
vi.mock("../../components/ui/input", () => ({ Input: (props: object) => <input {...props} /> }));
vi.mock("../../components/ui/textarea", () => ({
  Textarea: (props: object) => <textarea {...props} />,
}));
vi.mock("../../components/ui/switch", () => ({
  Switch: (props: { "aria-label"?: string }) => <input type="checkbox" {...props} />,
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

/** The checkboxes standing in for switches whose `aria-labelledby` names an element holding `name`. */
const switchesNamed = (root: ReactTestInstance, name: string) => {
  const text = (node: ReactTestInstance | string): string =>
    typeof node === "string" ? node : node.children.map(text).join("");
  return root.findAll(
    (node) =>
      node.type === "input" &&
      typeof node.props["aria-labelledby"] === "string" &&
      root.findAll(
        (label) =>
          typeof label.type === "string" &&
          label.props.id === node.props["aria-labelledby"] &&
          text(label) === name,
      ).length === 1,
  );
};

const SETTINGS = Schema.decodeSync(FactoryProjectSettings)({
  verifyCommand: { executable: "vp", args: ["test"] },
  blockingSeverities: ["medium"],
  highRiskEffort: "max",
  pipeline: { start: "owner" },
});
const DRAFT = factorySettingsDraft(SETTINGS);

const NOTICE =
  "The scheduled task Factory autopilot also starts items, every 10 min. It is no longer needed.";

const render = (
  draft: FactorySettingsDraft = DRAFT,
  scheduledStartNotice: string | null = null,
  repositories?: ReadonlyArray<string> | null,
) => {
  const onDraft = vi.fn<(draft: FactorySettingsDraft) => void>();
  const onOpenScheduledTasks = vi.fn<() => void>();
  let renderer: ReactTestRenderer | undefined;
  act(() => {
    renderer = create(
      <PipelineEditor
        draft={draft}
        errors={{}}
        providers={[]}
        disabled={false}
        scheduledStartNotice={scheduledStartNotice}
        onOpenScheduledTasks={onOpenScheduledTasks}
        onDraft={onDraft}
        {...(repositories === undefined ? {} : { repositories })}
      />,
    );
  });
  if (renderer === undefined) throw new Error("Nothing rendered.");
  return { renderer, root: renderer.root, onDraft, onOpenScheduledTasks };
};

const choose = (stage: string, value: ReadonlyArray<string>) => {
  const { root, onDraft } = render();
  const group = root.find(
    (node) => typeof node.type !== "string" && node.props["aria-label"] === stage,
  );
  act(() => group.props.onValueChange(value));
  return onDraft;
};

const rows = (root: ReactTestRenderer["root"]) =>
  root.findAll((node) => typeof node.type === "function" && node.type.name === "Stage");

/** Each pipeline row's name, in order. */
const rowNames = (root: ReactTestRenderer["root"]) =>
  rows(root).map((row) => row.props.label as string);

describe("PipelineEditor", () => {
  it("lists the queue choice, then the stage strip's steps under its names and in its order", () => {
    const strip = factoryStageStrip({ status: "running", stageRuns: [], childIds: [] }).map(
      (step) => step.label,
    );
    expect(strip).toStrictEqual(["Author", "Verify", "Review", "Pull request", "Merge"]);
    const { root } = render();
    expect(rowNames(root)).toStrictEqual([
      "Start queued items",
      "Authorize the rater's proposals",
      ...strip,
    ]);
  });

  it("gives the steps a project cannot change one line of what they do and no control", () => {
    const { root, renderer } = render();
    const fixed = rows(root).filter((row) =>
      ["Author", "Verify", "Pull request"].includes(row.props.label),
    );
    expect(fixed.map((row) => row.props.label)).toStrictEqual(["Author", "Verify", "Pull request"]);
    for (const row of fixed) {
      expect(row.props.detail).toMatch(/\S/);
      expect(row.props.control).toBeUndefined();
      expect(row.props.children).toBeUndefined();
      expect(row.findAll((node) => node.props["aria-label"] !== undefined)).toStrictEqual([]);
    }
    expect(JSON.stringify(renderer.toJSON())).not.toMatch(/by themselves in between/);
  });

  it("shows only lines each locale's catalog translates", () => {
    const automatic = {
      ...DRAFT,
      pipeline: { ...DRAFT.pipeline, start: "automatic" as const },
      intake: "automatic" as const,
    };
    const shown = [render(DRAFT).renderer, render(automatic).renderer].flatMap((renderer) =>
      renderer.root.findAllByType("p").flatMap((node) => node.children),
    );
    const lines = shown.filter(
      (text): text is string => typeof text === "string" && text.endsWith("."),
    );
    expect(lines).toContain("The built-in review of the change.");
    for (const [locale, catalog] of Object.entries(LOCALES)) {
      const untranslated = lines.filter((line) =>
        Object.entries(ENGLISH).every(
          ([key, english]) => english !== line || catalog[key] === line,
        ),
      );
      expect({ locale, untranslated }).toStrictEqual({ locale, untranslated: [] });
    }
  });

  it("says follow-through nowhere, as the strip does not", () => {
    expect(JSON.stringify(render().renderer.toJSON())).not.toMatch(/follow-through/i);
  });

  it("puts the code review switch, the reviewers and Add reviewer in the Review row", () => {
    const withReviewer = {
      ...DRAFT,
      pipeline: {
        ...DRAFT.pipeline,
        reviewers: [{ id: "r1", name: "Security", instructions: "Check auth.", model: null }],
      },
    };
    const { root } = render(withReviewer);
    const review = rows(root).find((row) => row.props.label === "Review");
    if (review === undefined) throw new Error("No Review row.");
    expect(switchesNamed(review, "Code review")).toHaveLength(1);
    expect(review.findAllByProps({ "aria-label": "Security name" }).length).toBeGreaterThan(0);
    expect(review.findAllByProps({ children: "Add reviewer" }).length).toBeGreaterThan(0);
  });

  it.each([
    ["Start queued items", "start"],
    ["Merge", "merge"],
  ] as const)(
    "sets %s to who the owner chooses, leaving the other stages alone",
    (stage, field) => {
      expect(DRAFT.pipeline[field]).toBe("owner");
      expect(choose(stage, ["automatic"]).mock.calls).toStrictEqual([
        [{ ...DRAFT, pipeline: { ...DRAFT.pipeline, [field]: "automatic" } }],
      ]);
      expect(choose(stage, ["owner"]).mock.calls).toStrictEqual([
        [{ ...DRAFT, pipeline: { ...DRAFT.pipeline, [field]: "owner" } }],
      ]);
    },
  );

  it.each(["Start queued items", "Authorize the rater's proposals", "Merge"])(
    "ignores an empty or unknown selection for %s",
    (stage) => {
      expect(choose(stage, []).mock.calls).toStrictEqual([]);
      expect(choose(stage, ["someone"]).mock.calls).toStrictEqual([]);
    },
  );

  it("sets who authorizes the rater's proposals on the project, leaving the pipeline alone", () => {
    expect(DRAFT.intake).toBe("owner");
    const stage = "Authorize the rater's proposals";
    expect(choose(stage, ["automatic"]).mock.calls).toStrictEqual([
      [{ ...DRAFT, intake: "automatic" }],
    ]);
    expect(choose(stage, ["owner"]).mock.calls).toStrictEqual([[{ ...DRAFT, intake: "owner" }]]);
  });

  it("shows no Approve plan row and keeps the stored plan approval in the draft", () => {
    const stored = {
      ...DRAFT,
      pipeline: { ...DRAFT.pipeline, planApproval: "automatic" as const },
    };
    const { root, onDraft } = render(stored);
    expect(rowNames(root)).not.toContain("Plan approval");
    act(() =>
      root
        .find((node) => typeof node.type !== "string" && node.props["aria-label"] === "Merge")
        .props.onValueChange(["automatic"]),
    );
    expect(onDraft.mock.calls[0]?.[0].pipeline.planApproval).toBe("automatic");
  });

  it("renders no select when there are no reviewers", () => {
    expect(DRAFT.pipeline.reviewers).toStrictEqual([]);
    const { root } = render();
    expect(root.findAll((node) => node.props["data-select"] === true)).toStrictEqual([]);
  });

  it.each([true, false])(
    "says no On or Off beside the code review switch (on: %s)",
    (codeReview) => {
      const json = JSON.stringify(
        render({ ...DRAFT, pipeline: { ...DRAFT.pipeline, codeReview } }).renderer.toJSON(),
      );
      expect(json).not.toMatch(/"(On|Off)"/);
    },
  );

  it("names the scheduled tasks that also start items only while Start is automatic", () => {
    const texts = (root: ReactTestRenderer["root"]) =>
      root.findAllByType("p").flatMap((node) => node.children);
    const automatic = { ...DRAFT, pipeline: { ...DRAFT.pipeline, start: "automatic" as const } };

    const shown = render(automatic, NOTICE);
    expect(texts(shown.root)).toContain(NOTICE);
    expect(texts(shown.root)).toContain("Starts queued items by itself, highest priority first.");
    act(() => shown.root.findByProps({ children: "Open scheduled tasks" }).parent?.props.onClick());
    expect(shown.onOpenScheduledTasks).toHaveBeenCalledOnce();

    const owner = render(DRAFT, NOTICE).root;
    expect(texts(owner)).not.toContain(NOTICE);
    expect(owner.findAllByProps({ children: "Open scheduled tasks" })).toStrictEqual([]);

    expect(texts(render(automatic, null).root)).not.toContain(NOTICE);
  });

  describe("the merge order of a project of several repositories", () => {
    const REPOSITORIES = ["api", "libs/shared", "web"];
    const saved = {
      ...DRAFT,
      repositoryMergeOrder: ["web"],
      base: { ...SETTINGS, repositoryMergeOrder: ["web"] },
    };
    const mergeRow = (root: ReactTestInstance) => {
      const row = rows(root).find((entry) => entry.props.label === "Merge");
      if (row === undefined) throw new Error("No Merge row.");
      return row;
    };
    const orderOf = (root: ReactTestInstance) =>
      mergeRow(root)
        .findAll((node) => node.type === "ol" && node.props["aria-label"] === "Merge order")
        .flatMap((list) => list.findAllByType("li"))
        .map((item) => {
          const text = (node: ReactTestInstance | string): string =>
            typeof node === "string" ? node : node.children.map(text).join("");
          return text(item);
        });
    const move = (root: ReactTestInstance, label: string) =>
      root.find((node) => node.type === "button" && node.props["aria-label"] === label);

    it("lists the project's repositories under Merge, those the order names first", () => {
      const { root } = render(saved, null, REPOSITORIES);
      expect(orderOf(root)).toStrictEqual(["1. web", "2. api", "3. libs/shared"]);
      expect(move(root, "Move web earlier").props.disabled).toBe(true);
      expect(move(root, "Move libs/shared later").props.disabled).toBe(true);
      expect(move(root, "Move api earlier").props.disabled).toBe(false);
    });

    it("moves one up with its button, a native button the keyboard reaches, and saves the new order", () => {
      const { root, onDraft } = render(saved, null, REPOSITORIES);
      const up = move(root, "Move libs/shared earlier");
      // A button element, not a styled div: Tab reaches it and Enter or Space presses it.
      expect(up.type).toBe("button");
      act(() => up.props.onClick());
      const moved = onDraft.mock.calls[0]?.[0];
      if (moved === undefined) throw new Error("Nothing moved.");
      expect(orderOf(render(moved, null, REPOSITORIES).root)).toStrictEqual([
        "1. web",
        "2. libs/shared",
        "3. api",
      ]);
      const target = {
        environmentId: EnvironmentId.make("env-1"),
        projectId: ProjectId.make("p1"),
      };
      const save = factorySettingsSave(
        target,
        { supported: true, connected: true, writePermitted: true },
        { target, draft: moved },
      );
      expect(
        save._tag === "Save" ? save.request.input.settings.repositoryMergeOrder : save,
      ).toStrictEqual(["web", "libs/shared", "api"]);
    });

    it("moves one down with its button", () => {
      const { root, onDraft } = render(saved, null, REPOSITORIES);
      act(() => move(root, "Move web later").props.onClick());
      expect(onDraft.mock.calls[0]?.[0].repositoryMergeOrder).toStrictEqual([
        "api",
        "web",
        "libs/shared",
      ]);
    });

    it.each([
      ["a project of one repository", ["web"]],
      ["a project whose repositories are not read yet", null],
      ["a project with no repository listed", []],
    ] as const)("is not shown for %s", (_case, repositories) => {
      const { root, renderer } = render(saved, null, repositories);
      expect(mergeRow(root).findAll((node) => node.type === "ol")).toStrictEqual([]);
      expect(JSON.stringify(renderer.toJSON())).not.toMatch(/Merge order/);
    });

    it("is not shown when the editor is given no repositories", () => {
      expect(JSON.stringify(render().renderer.toJSON())).not.toMatch(/Merge order/);
    });
  });
});

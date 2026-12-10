import {
  factorySettingsDraft,
  type FactorySettingsDraft,
} from "@t3tools/client-runtime/fd/factory";
import { FactoryProjectSettings } from "@t3tools/contracts/fd/factory";
import * as Schema from "effect/Schema";
import type { ReactNode } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { describe, expect, it, vi } from "vite-plus/test";

import { PipelineEditor } from "./PipelineEditor";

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
      />,
    );
  });
  if (renderer === undefined) throw new Error("Nothing rendered.");
  return { root: renderer.root, onDraft, onOpenScheduledTasks };
};

const choose = (stage: string, value: ReadonlyArray<string>) => {
  const { root, onDraft } = render();
  const group = root.find(
    (node) => typeof node.type !== "string" && node.props["aria-label"] === stage,
  );
  act(() => group.props.onValueChange(value));
  return onDraft;
};

describe("PipelineEditor", () => {
  it.each([
    ["Start", "start"],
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

  it.each(["Start", "Merge"])("ignores an empty or unknown selection for %s", (stage) => {
    expect(choose(stage, []).mock.calls).toStrictEqual([]);
    expect(choose(stage, ["someone"]).mock.calls).toStrictEqual([]);
  });

  it("shows no Approve plan row and keeps the stored plan approval in the draft", () => {
    const stored = {
      ...DRAFT,
      pipeline: { ...DRAFT.pipeline, planApproval: "automatic" as const },
    };
    const { root, onDraft } = render(stored);
    const labels = root
      .findAll((node) => typeof node.props.label === "string")
      .map((node) => node.props.label);
    expect([...new Set(labels)]).toEqual(["Start", "Code review", "Merge"]);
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

  it("names the code review switch's state beside it", () => {
    const text = (draft: FactorySettingsDraft) =>
      render(draft)
        .root.findAllByType("span")
        .flatMap((node) => node.children);
    expect(text({ ...DRAFT, pipeline: { ...DRAFT.pipeline, codeReview: true } })).toContain("On");
    expect(text({ ...DRAFT, pipeline: { ...DRAFT.pipeline, codeReview: false } })).toContain("Off");
  });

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
});

/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  type FactoryDelivery,
  FactoryDeliveryId,
  type FactoryReviewSummary,
} from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("react-native", () => ({
  View: ({
    children,
    accessibilityLabel,
  }: {
    children?: ReactNode;
    accessibilityLabel?: string;
  }) => <div aria-label={accessibilityLabel}>{children}</div>,
  Pressable: ({ children }: { children?: ReactNode }) => <button>{children}</button>,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));

import { FactoryReviewBlockNotes } from "./FactoryReviewNotes";

const review = (count: number): FactoryReviewSummary => ({
  headSha: "0123456789abcdef0123456789abcdef01234567",
  verdict: "changes-required",
  blocking: true,
  findings: { high: count, medium: 0, low: 0 },
  reviewedAt: "2026-12-09T09:05:00.000Z",
  details: {
    findings: Array.from({ length: count }, (_, index) => ({
      id: `finding-${index + 1}`,
      severity: "high" as const,
      required: true,
      blocking: true,
      file: `src/file${index + 1}.ts`,
      line: index + 1,
      detail: `Reviewer note ${index + 1}.`,
    })),
    criteria: [],
    missingEvidence: [],
    omitted: { findings: 0, criteria: 0, missingEvidence: 0 },
  },
});

const delivery = (overrides: Partial<FactoryDelivery>): FactoryDelivery => ({
  deliveryId: FactoryDeliveryId.make("delivery-a"),
  projectId: ProjectId.make("project-a"),
  itemRef: {
    sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
    itemId: WorkItemId.make("fd-aaaaaa"),
  },
  childIds: [],
  status: "blocked",
  rounds: { fix: 0, review: 1 },
  threads: {},
  receipts: [],
  reviews: [review(4)],
  stageRuns: [],
  createdAt: "2026-12-09T09:00:00.000Z",
  updatedAt: "2026-12-09T09:05:00.000Z",
  ...overrides,
});

let root: Root;
let container: HTMLElement;

const render = (value: FactoryDelivery | undefined) =>
  act(() => root.render(<FactoryReviewBlockNotes delivery={value} />));
const notes = () => container.querySelector('[aria-label="Reviewer notes"]')?.textContent ?? null;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("the last review's notes on the mobile card of a delivery its review blocked", () => {
  it.each<[string, Partial<FactoryDelivery>]>([
    ["a review that required changes", { blockReason: "review_changes_required" }],
    [
      "a repeated failure at review",
      { blockReason: "repeated_failure", stage: { name: "review", kind: "agent" } },
    ],
  ])("shows three of them for %s and says where the rest are", (_name, overrides) => {
    render(delivery(overrides));
    const text = notes();
    expect(text).toContain("The reviewer left 4 notes for you.");
    expect(text).toContain("Blockingsrc/file1.ts:1Reviewer note 1.");
    for (const index of [1, 2, 3]) expect(text).toContain(`Reviewer note ${index}.`);
    expect(text).not.toContain("Reviewer note 4.");
    expect(text).toContain("1 more under Details");
  });

  it.each<[string, FactoryDelivery | undefined]>([
    ["a failed verify", delivery({ blockReason: "verify_failed" })],
    [
      "a repeated failure at verify",
      delivery({ blockReason: "repeated_failure", stage: { name: "verify", kind: "command" } }),
    ],
    ["a pull request ready for review", delivery({ status: "pr_open", proceeding: false })],
    ["a delivery not listed yet", undefined],
  ])("shows none for %s", (_name, value) => {
    render(value);
    expect(container.textContent).toBe("");
  });
});

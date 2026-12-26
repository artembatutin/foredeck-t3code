/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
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
  ScrollView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  Pressable: ({
    children,
    accessibilityState,
    onPress,
  }: {
    children?: ReactNode;
    accessibilityState?: { expanded?: boolean };
    onPress: () => void;
  }) => (
    <button data-row="" aria-expanded={accessibilityState?.expanded} onClick={onPress}>
      {children}
    </button>
  ),
  StyleSheet: { create: <T,>(styles: T) => styles },
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/ListSection", () => ({
  ListSection: ({ title, children }: { title?: string; children?: ReactNode }) => (
    <section aria-label={title}>
      <h3>{title}</h3>
      {children}
    </section>
  ),
}));
vi.mock("../../components/StatusPill", () => ({
  StatusPill: ({ label, pillClassName }: { label: string; pillClassName: string }) => (
    <i data-pill={pillClassName}>{label}</i>
  ),
}));
vi.mock("../../native/CodeBlockFrame", () => ({
  CodeBlockFrame: ({ actions, children }: { actions?: ReactNode; children?: ReactNode }) => (
    <div>
      {actions}
      {children}
    </div>
  ),
  CodeBlockHeaderButton: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button aria-label={label} onClick={onPress} />
  ),
}));
vi.mock("../../features/threads/markdownCodeHighlightState", () => ({
  useMarkdownCodeHighlight: () => undefined,
}));
vi.mock("../../lib/highlights", () => ({ withTokenStarts: () => [] }));
vi.mock("../../lib/copyTextWithHaptic", () => ({ copyTextWithHaptic: vi.fn() }));
vi.mock("../../lib/mobileTheme", () => ({ themeColorWithAlpha: (color: string) => color }));

import { factoryReviewCodeBlock } from "./FactoryReviewCodeBlock";

const textStyle = {
  color: "#000",
  strongColor: "#000",
  mutedColor: "#666",
  codeColor: "#333",
  linkColor: "#00f",
  fontFamily: "System",
  monoFontFamily: "Menlo",
  fontSize: 15,
} as unknown as Parameters<typeof factoryReviewCodeBlock>[1];

const finding = (
  id: string,
  severity: "high" | "medium" | "low",
  required: boolean,
  detail = `${id} first line.\nThe rest of ${id}.`,
) => ({ id, severity, required, file: `src/${id}.ts`, line: 4, detail });

const code = JSON.stringify({
  verdict: "changes-required",
  findings: [
    finding("nit", "low", false),
    finding("should-fix", "medium", false),
    finding("blocking", "low", true),
  ],
  acceptance: [
    {
      criterion: 1,
      requirement: "Exports a header",
      status: "verified",
      evidence: "Seen.",
      paths: [],
    },
    {
      criterion: 2,
      requirement: "Escapes commas",
      status: "failed",
      evidence: "A comma splits the row.",
      paths: ["src/csv.test.ts"],
    },
  ],
  missing_evidence: ["No test exports an empty table."],
});

let root: Root;
let container: HTMLElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root.render(factoryReviewCodeBlock(code, textStyle, "light")));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const section = (label: string) => container.querySelector(`[aria-label="${label}"]`)!;
const rows = (label: string) =>
  Array.from(section(label).querySelectorAll<HTMLButtonElement>("button[data-row]"));

describe("the phone's Factory review card", () => {
  it("shows each finding as one row, Blocking, Should fix and Nit in order, with no headings", () => {
    const findings = rows("Findings");
    expect(findings.map((row) => row.querySelector("i")?.textContent)).toEqual([
      "Blocking",
      "Should fix",
      "Nit",
    ]);
    expect(findings.map((row) => row.querySelector("i")?.dataset.pill)).toEqual([
      "bg-danger",
      "bg-warning",
      "bg-subtle",
    ]);
    expect(findings[0]!.textContent).toBe("Blockingsrc/blocking.ts:4blocking first line.");
    expect(container.textContent).not.toMatch(/severity|Required|Optional/);
  });

  it("opens a finding's whole text in place and closes it again", () => {
    const row = rows("Findings")[1]!;
    expect(row.getAttribute("aria-expanded")).toBe("false");
    expect(row.textContent).not.toContain("The rest of should-fix.");
    act(() => row.click());
    expect(row.getAttribute("aria-expanded")).toBe("true");
    expect(row.textContent).toContain("The rest of should-fix.");
    act(() => row.click());
    expect(row.getAttribute("aria-expanded")).toBe("false");
    expect(row.textContent).not.toContain("The rest of should-fix.");
  });

  it("lists acceptance below the findings, a failed criterion open and a verified one closed", () => {
    const [verified, failed] = rows("Acceptance");
    expect(verified!.textContent).toBe("Verified1.Exports a header");
    expect(verified!.getAttribute("aria-expanded")).toBe("false");
    expect(failed!.getAttribute("aria-expanded")).toBe("true");
    expect(section("Acceptance").textContent).toContain("A comma splits the row.");
    expect(section("Acceptance").textContent).toContain("src/csv.test.ts");
    expect(section("Acceptance").textContent).not.toContain("Seen.");
    const text = container.textContent ?? "";
    expect(text.indexOf("Exports a header")).toBeGreaterThan(text.indexOf("blocking first line."));
  });

  it("titles what could not be checked Not verified", () => {
    expect(section("Not verified").textContent).toBe("Not verifiedNo test exports an empty table.");
    expect(container.textContent).not.toContain("Missing evidence");
  });
});

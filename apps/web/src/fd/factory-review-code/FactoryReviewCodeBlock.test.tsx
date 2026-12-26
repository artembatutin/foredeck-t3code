import type { ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  const sourceGT = await (await import("gt-react/testing")).getGT();
  return { ...gt, useGT: () => sourceGT };
});
vi.mock("../../components/chat/MarkdownCodeBlock", () => ({
  MarkdownCodeBlock: ({ viewToggle, children }: { viewToggle: ReactNode; children: ReactNode }) => (
    <div>
      {viewToggle}
      {children}
    </div>
  ),
}));
vi.mock("../../components/ui/button", () => ({
  Button: ({ render: _render, ...props }: { render?: unknown }) => <button {...props} />,
}));
vi.mock("../../components/ui/badge", () => ({
  Badge: ({ children, ...props }: { children?: ReactNode }) => <span {...props}>{children}</span>,
}));

import { FactoryReviewCodeBlock } from "./FactoryReviewCodeBlock";

const finding = (
  id: string,
  severity: "high" | "medium" | "low",
  required: boolean,
  detail = `${id} first line.\nThe rest of ${id}.`,
) => ({ id, severity, required, file: `src/${id}.ts`, line: 4, detail });

const reviewCode = (findings: ReadonlyArray<ReturnType<typeof finding>>) =>
  JSON.stringify({
    verdict: "changes-required",
    findings,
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

const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");

let view: ReactTestRenderer | null = null;
const render = async (code: string) => {
  await act(async () => {
    view = create(
      <FactoryReviewCodeBlock
        code={code}
        fenceTitle={null}
        theme="light"
        renderFilePath={(path, line) => (
          <a data-file={path}>{line === null ? path : `${path}:${line}`}</a>
        )}
        fallback={<p>fallback</p>}
      >
        <pre>highlighted json</pre>
      </FactoryReviewCodeBlock>,
    );
  });
  return view!.root;
};
afterEach(async () => {
  if (view !== null) await act(async () => view!.unmount());
  view = null;
});

const list = (root: ReactTestInstance, label: string) =>
  root.find((node) => node.type === "ol" && node.props["aria-label"] === label);
const rows = (root: ReactTestInstance, label: string) =>
  list(root, label).findAll((node) => node.type === "li" && node.props["data-review-row"] === "");
const rowButton = (row: ReactTestInstance) => row.find((node) => node.type === "button");
const badgeOf = (row: ReactTestInstance) =>
  row.find((node) => node.props["data-review-badge"] !== undefined);

describe("a Factory review in a thread", () => {
  it("shows one finding of each kind as Blocking, Should fix and Nit rows, without headings", async () => {
    const root = await render(
      reviewCode([
        finding("nit", "low", false),
        finding("should-fix", "medium", false),
        finding("blocking", "high", false),
      ]),
    );
    const findings = rows(root, "Findings");
    expect(findings.map((row) => textOf(badgeOf(row)))).toEqual(["Blocking", "Should fix", "Nit"]);
    expect(findings.map((row) => badgeOf(row).props.variant)).toEqual([
      "error",
      "warning",
      "outline",
    ]);
    expect(textOf(findings[0]!)).toBe("Blockingsrc/blocking.ts:4blocking first line.");
    expect(
      findings[0]!.findAll((node) => node.props["data-file"] === "src/blocking.ts"),
    ).toHaveLength(1);
    const text = textOf(root);
    expect(text).not.toMatch(/severity|Required|Optional|Missing evidence/);
  });

  it("opens a finding's whole text in place and closes it again", async () => {
    const root = await render(reviewCode([finding("should-fix", "medium", false)]));
    const row = () => rows(root, "Findings")[0]!;
    expect(rowButton(row()).props["aria-expanded"]).toBe(false);
    expect(textOf(row())).not.toContain("The rest of should-fix.");
    await act(async () => rowButton(row()).props.onClick());
    expect(rowButton(row()).props["aria-expanded"]).toBe(true);
    expect(textOf(row())).toContain("The rest of should-fix.");
    await act(async () => rowButton(row()).props.onClick());
    expect(rowButton(row()).props["aria-expanded"]).toBe(false);
    expect(textOf(row())).not.toContain("The rest of should-fix.");
  });

  it("lists acceptance below the findings, a failed criterion open and a verified one closed", async () => {
    const root = await render(reviewCode([finding("nit", "low", false)]));
    const [verified, failed] = rows(root, "Acceptance");
    expect(textOf(verified!)).toBe("Verified1.Exports a header");
    expect(rowButton(verified!).props["aria-expanded"]).toBe(false);
    expect(rowButton(failed!).props["aria-expanded"]).toBe(true);
    expect(textOf(failed!)).toContain("A comma splits the row.");
    expect(failed!.findAll((node) => node.props["data-file"] === "src/csv.test.ts")).toHaveLength(
      1,
    );
    await act(async () => rowButton(failed!).props.onClick());
    expect(textOf(rows(root, "Acceptance")[1]!)).not.toContain("A comma splits the row.");
    const text = textOf(root);
    expect(text.indexOf("Exports a header")).toBeGreaterThan(text.indexOf("nit first line."));
    const notVerified = root.find(
      (node) => node.type === "ul" && node.props["aria-label"] === "Not verified",
    );
    expect(textOf(notVerified)).toBe("No test exports an empty table.");
  });

  it("shows Markdown and HTML in a finding as written", async () => {
    const detail =
      "**Bold** and <b>tags</b> [link](https://example.com)\n<script>alert(1)</script>";
    const root = await render(reviewCode([finding("raw", "medium", false, detail)]));
    const row = rows(root, "Findings")[0]!;
    await act(async () => rowButton(row).props.onClick());
    expect(rowButton(rows(root, "Findings")[0]!).props.children).toBe(detail);
    expect(
      root.findAll(
        (node) =>
          ["b", "strong", "script", "a"].includes(node.type as string) &&
          node.props["data-file"] === undefined,
      ),
    ).toHaveLength(0);
  });

  it("switches to the JSON and back", async () => {
    const root = await render(reviewCode([]));
    expect(textOf(root)).toContain("Factory review");
    const toggle = root.find(
      (node) => node.type === "button" && node.props["aria-label"] === "Show JSON",
    );
    await act(async () => toggle.props.onClick());
    expect(textOf(root)).toContain("highlighted json");
    expect(textOf(root)).not.toContain("Factory review");
  });
});

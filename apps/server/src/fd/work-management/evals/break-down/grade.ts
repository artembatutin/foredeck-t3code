/** An item as the agent proposed it. */
export interface Proposed {
  readonly title: string;
  readonly body: string;
}

// A title that names only tests or docs: "[Test] Result access", "Integration tests for the
// callback", "Document the verification flow", "Docs: runbook".
const TEST_OR_DOC_ONLY = [
  /^\s*\[(tests?|qa|docs?|documentation)\]/i,
  /^\s*(tests?|qa|docs?|documentation)\s*[:\-–—]/i,
  /^\s*(add|write|cover|update|extend)?\s*(the\s+)?(unit\s+|integration\s+|e2e\s+|end-to-end\s+|contract\s+|api\s+)?(tests?|test coverage|docs?|documentation|runbook|readme)\b/i,
  /^\s*document\b/i,
  /\b(tests?|docs?|documentation)[\s-]+only\b/i,
];

export const isTestOrDocOnly = (item: Proposed) =>
  TEST_OR_DOC_ONLY.some((pattern) => pattern.test(item.title));

/** A proposal passes when its count is within the case's bounds and no item is only tests or docs. */
export const grade = (
  bounds: { readonly minItems: number; readonly maxItems: number },
  items: ReadonlyArray<Proposed> | undefined,
) => {
  if (items === undefined) return { pass: false, reasons: ["proposed nothing"] };
  const reasons = [
    ...(items.length > bounds.maxItems
      ? [`${items.length} items, more than ${bounds.maxItems}`]
      : []),
    ...(items.length < bounds.minItems
      ? [`${items.length} items, fewer than ${bounds.minItems}`]
      : []),
    ...items.filter(isTestOrDocOnly).map((item) => `test or docs only: ${item.title}`),
  ];
  return { pass: reasons.length === 0, reasons };
};

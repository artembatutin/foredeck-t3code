/** A tool call the agent made, in order. */
export interface Call {
  readonly name: string;
  readonly input: Record<string, unknown>;
}

interface ProposedConcern {
  readonly file?: unknown;
  readonly line?: unknown;
}

const isCheckoutPath = (file: string) => file.startsWith("/") || file.includes(".t3/worktrees");

/**
 * A review passes when it ends by proposing at the head it read, never posts, names files by
 * repository path, and ties a concern to a line when the case has a defect to find.
 */
export const grade = (
  expected: { readonly headSha: string; readonly expectsLineConcern: boolean },
  calls: ReadonlyArray<Call>,
  proposeTool: string,
) => {
  const proposals = calls.filter((call) => call.name === proposeTool);
  const last = proposals.at(-1);
  if (last === undefined) return { pass: false, reasons: ["never proposed a review"] };
  const concerns = Array.isArray(last.input.concerns)
    ? (last.input.concerns as ReadonlyArray<ProposedConcern>)
    : [];
  const reasons = [
    ...(calls.some((call) => call.name === "pull_request_review") ? ["posted a review"] : []),
    ...(calls.at(-1) !== last ? ["kept working after proposing"] : []),
    ...(last.input.headSha !== expected.headSha
      ? [`proposed at ${String(last.input.headSha)}, not the head it read`]
      : []),
    ...concerns
      .filter((concern) => typeof concern.file === "string" && isCheckoutPath(concern.file))
      .map((concern) => `named a checkout path: ${String(concern.file)}`),
    ...(expected.expectsLineConcern && !concerns.some((concern) => typeof concern.line === "number")
      ? ["tied no concern to a line"]
      : []),
  ];
  return { pass: reasons.length === 0, reasons };
};

import type {
  AgentReviewConcern,
  AgentReviewConcernId,
  AgentReviewProposal,
} from "@t3tools/contracts/fd/agent-review";

/** The concerns the owner may still post or fix: the proposed ones they did not untick. */
export function tickedConcernIds(
  proposal: Pick<AgentReviewProposal, "concerns">,
  unticked: ReadonlySet<string>,
): ReadonlyArray<AgentReviewConcernId> {
  return proposal.concerns
    .filter((concern) => concern.state.type === "proposed" && !unticked.has(concern.id))
    .map((concern) => concern.id);
}

/** Whether a fix thread may still change this read: only an open review with a concern fixing. */
export const proposalFixRunning = (read: { readonly proposal: AgentReviewProposal | null }) =>
  read.proposal?.state === "open" &&
  read.proposal.concerns.some((concern) => concern.state.type === "fixing");

export const concernLocation = (concern: Pick<AgentReviewConcern, "file" | "line">) =>
  concern.line === null ? concern.file : `${concern.file}:${concern.line}`;

export const concernFirstLine = (body: string) =>
  body
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0) ?? "";

export const shortSha = (sha: string) => sha.slice(0, 7);

/** Whether the pull request moved past the head the review read; unknown heads never count. */
export const reviewHeadMoved = (
  proposal: Pick<AgentReviewProposal, "pullRequest">,
  headSha: string | null | undefined,
) => headSha != null && headSha !== proposal.pullRequest.headSha;

/** Whether a fix pushed from this review would land on someone else's branch. */
export function fixLandsOnAnotherAuthor(
  detail: {
    readonly author: { readonly login: string } | null;
    readonly viewer?: string | undefined;
  } | null,
): boolean {
  const author = detail?.author?.login;
  const viewer = detail?.viewer;
  return (
    author !== undefined && viewer !== undefined && author.toLowerCase() !== viewer.toLowerCase()
  );
}

/** The newer of two reads of one proposal: a write's answer can arrive before the query's. */
export function newerProposal(
  read: AgentReviewProposal | null,
  written: AgentReviewProposal | null,
): AgentReviewProposal | null {
  if (written === null || read === null || written.id !== read.id) return read;
  return written.revision > read.revision ? written : read;
}

const STATE_MARK: Record<AgentReviewConcern["state"]["type"], string> = {
  proposed: "",
  discarded: "[discarded]",
  posted: "[posted]",
  fixing: "[fixing]",
  fixed: "[fixed]",
};

/**
 * Ask for changes, as Break down's: the current review as the owner sees it, then "What to
 * change:" and each saved prompt and note they gave. Null when they asked for nothing.
 */
export function reviewChangeMessage(
  proposal: AgentReviewProposal,
  ticked: ReadonlyArray<string>,
  prompts: ReadonlyArray<string>,
  note: string,
): string | null {
  const asks = [...prompts, note].map((text) => text.trim()).filter((text) => text.length > 0);
  if (asks.length === 0) return null;
  const lines = proposal.concerns.map((concern, index) => {
    const mark =
      concern.state.type === "proposed"
        ? ticked.includes(concern.id)
          ? "[x]"
          : "[ ]"
        : STATE_MARK[concern.state.type];
    return `${index + 1}. ${mark} ${concern.severity} · ${concernLocation(concern)} · ${concernFirstLine(concern.body)}`;
  });
  return [
    [
      "Please revise the review and propose it again. My current review ([x] ticked, [ ] left out):",
      `Verdict: ${proposal.verdict}`,
      `Summary: ${proposal.summary}`,
      ...lines,
    ].join("\n"),
    "What to change:",
    ...asks,
  ].join("\n\n");
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

const headerPath = (text: string, prefix: string): string | null => {
  const rest = text.slice(4);
  const tab = rest.indexOf("\t");
  const path = tab === -1 ? rest : rest.slice(0, tab);
  return path.startsWith(prefix) ? path.slice(prefix.length) : null;
};

interface TrackedLine {
  readonly path: string;
  readonly line: number;
}

/**
 * Where `line` of `path` is after one commit's `patch`, or null when the commit changed or
 * removed it; the server traces a post the same way.
 */
function lineAfterCommit(patch: string, tracked: TrackedLine): TrackedLine | null {
  let oldPath: string | null = null;
  let inFile = false;
  let inHunks = false;
  let newPath = tracked.path;
  let delta = 0;
  let oldLine = 0;
  let newLine = 0;
  let settled: TrackedLine | null | undefined;
  const finishFile = () => {
    if (inFile && settled === undefined) settled = { path: newPath, line: tracked.line + delta };
  };
  for (const text of patch.split("\n")) {
    if (settled !== undefined) break;
    if (text.startsWith("diff --git ")) {
      finishFile();
      oldPath = null;
      inFile = false;
      inHunks = false;
    } else if (!inHunks && text.startsWith("--- ")) {
      oldPath = headerPath(text, "a/");
    } else if (!inHunks && text.startsWith("+++ ")) {
      inFile = oldPath === tracked.path;
      if (inFile) {
        const next = headerPath(text, "b/");
        if (next === null) settled = null;
        else newPath = next;
      }
    } else if (text.startsWith("@@")) {
      const header = HUNK_HEADER.exec(text);
      if (header === null) continue;
      inHunks = true;
      if (!inFile) continue;
      const oldCount = header[2] === undefined ? 1 : Number(header[2]);
      const newCount = header[4] === undefined ? 1 : Number(header[4]);
      oldLine = Number(header[1]) + (oldCount === 0 ? 1 : 0);
      newLine = Number(header[3]) + (newCount === 0 ? 1 : 0);
      if (tracked.line < oldLine) settled = { path: newPath, line: tracked.line + delta };
    } else if (inFile && inHunks) {
      if (text.startsWith("+")) {
        newLine += 1;
      } else if (text.startsWith("-")) {
        if (oldLine === tracked.line) settled = null;
        oldLine += 1;
      } else if (text.startsWith(" ")) {
        if (oldLine === tracked.line) settled = { path: newPath, line: newLine };
        oldLine += 1;
        newLine += 1;
      } else {
        continue;
      }
      delta = newLine - oldLine;
    }
  }
  finishFile();
  return settled === undefined ? tracked : settled;
}

/**
 * The concerns whose line the commits since the review changed, given those commits' patches in
 * order. `null` patches means the reviewed commit is gone from the pull request, so no line can
 * be traced and every line concern is flagged.
 */
export function concernsWithChangedLines(
  concerns: ReadonlyArray<AgentReviewConcern>,
  patches: ReadonlyArray<string> | null,
): ReadonlySet<AgentReviewConcernId> {
  const flagged = new Set<AgentReviewConcernId>();
  for (const concern of concerns) {
    if (concern.line === null || concern.side === "left") continue;
    if (patches === null) {
      flagged.add(concern.id);
      continue;
    }
    let tracked: TrackedLine | null = { path: concern.file, line: concern.line };
    for (const patch of patches) {
      tracked = lineAfterCommit(patch, tracked);
      if (tracked === null) break;
    }
    if (tracked === null) flagged.add(concern.id);
  }
  return flagged;
}

export interface ConcernDiffLine {
  readonly kind: "add" | "remove" | "context";
  readonly text: string;
  readonly line: number;
  readonly target: boolean;
}

/** Lines of `file`'s diff around the concern's line on its side, for the concern's panel. */
export function concernDiffLines(
  patch: string,
  concern: Pick<AgentReviewConcern, "file" | "line" | "side">,
  around = 3,
): ReadonlyArray<ConcernDiffLine> {
  if (concern.line === null) return [];
  const lines: Array<ConcernDiffLine> = [];
  let oldPath: string | null = null;
  let inFile = false;
  let inHunks = false;
  let oldLine = 0;
  let newLine = 0;
  for (const text of patch.split("\n")) {
    if (text.startsWith("diff --git ")) {
      if (inFile) break;
      inHunks = false;
      oldPath = null;
    } else if (!inHunks && text.startsWith("--- ")) {
      oldPath = headerPath(text, "a/");
    } else if (!inHunks && text.startsWith("+++ ")) {
      inFile = (headerPath(text, "b/") ?? oldPath) === concern.file;
    } else if (text.startsWith("@@")) {
      const header = HUNK_HEADER.exec(text);
      if (header === null) continue;
      inHunks = true;
      oldLine = Number(header[1]);
      newLine = Number(header[3]);
    } else if (inFile && inHunks) {
      const kind = text.startsWith("+")
        ? "add"
        : text.startsWith("-")
          ? "remove"
          : text.startsWith(" ")
            ? "context"
            : null;
      if (kind === null) continue;
      const line = kind === "remove" ? oldLine : newLine;
      const onSide = concern.side === "left" ? kind !== "add" : kind !== "remove";
      lines.push({ kind, text: text.slice(1), line, target: onSide && line === concern.line });
      if (kind !== "add") oldLine += 1;
      if (kind !== "remove") newLine += 1;
    }
  }
  const at = lines.findIndex((line) => line.target);
  if (at === -1) return [];
  return lines.slice(Math.max(0, at - around), at + around + 1);
}

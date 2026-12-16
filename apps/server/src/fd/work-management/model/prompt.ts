import {
  type WorkItemDetail,
  type WorkThreadMode,
  workItemClosingLine,
  workItemRefString,
} from "@t3tools/contracts/fd/work-management";
import { slugWithoutAiNames } from "@t3tools/shared/fd/publishedNames";

import { truncateText } from "./bounds.ts";
import { WORK_BREAKDOWN_RULE } from "./itemSize.ts";

/**
 * The first message of a thread started from a Work item, and the branch it works on. Both are
 * pure so the exact text an agent receives is tested, not inferred.
 */

/** What a started thread reads about its item; links and capabilities are not prompt material. */
export type WorkPromptItem = Omit<WorkItemDetail, "links" | "capabilities">;

const PROMPT_BODY_MAX_CHARS = 16_000;
export const PROMPT_COMMENTS_MAX = 10;
const PROMPT_COMMENT_MAX_CHARS = 2_000;
const TITLE_MAX_CHARS = 100;
const BRANCH_SLUG_MAX_CHARS = 40;

/** The key a branch name can carry: `fd-7k3qa2`, `gh-123`, `PROJ-12`. */
const workBranchKey = (item: Pick<WorkPromptItem, "kind" | "ref">): string =>
  item.kind === "github" ? `gh-${item.ref.itemId}` : item.ref.itemId;

/**
 * `feature/<key>-<slug>`, the fork's neutral prefix. The Jira key keeps its case so tracker
 * automations recognize it; the slug keeps only lowercase letters, digits and single dashes, with
 * no AI agent, model or provider name. Only new branches read this: a delivery keeps the branch it
 * stored.
 */
export const workBranchName = (item: Pick<WorkPromptItem, "kind" | "ref" | "title">): string => {
  const { key, slug } = workBranchParts(item);
  return slug.length === 0 ? `feature/${key}` : `feature/${key}-${slug}`;
};

/** The key and title slug `workBranchName` names a branch with, for other branch patterns. */
export const workBranchParts = (item: Pick<WorkPromptItem, "kind" | "ref" | "title">) => ({
  key: workBranchKey(item),
  slug: slugWithoutAiNames(item.title, BRANCH_SLUG_MAX_CHARS),
});

/** `<key>: <title>`, cut to the thread title limit. */
export const workThreadTitle = (item: Pick<WorkPromptItem, "key" | "title">): string =>
  truncateText(`${item.key}: ${item.title}`, TITLE_MAX_CHARS).text;

const MODE_INSTRUCTIONS: Record<WorkThreadMode, string> = {
  scope:
    "Mode: scope. Investigate the item and reply with a plan, its risks and your confidence. Change no files. Post the plan once with work_comment.",
  plan: "Mode: plan. Write the implementation plan, then stop and ask before changing anything.",
  implement:
    "Mode: implement. Implement the item, verify it, and open exactly one pull request with a short Conventional title, `<type>(<scope>): <key> <summary>`, whose body references the item. Never open a second pull request for it.",
  // Factory's planner states the same rules for a breakdown; Work cannot import it.
  breakdown: [
    "Mode: break down. Split the item into child items for the owner to review.",
    "Read the item, and its parent and linked documents where work_read offers them. Look at the code only as far as the split needs.",
    "Call work_read with `item` `<ref>`, `withParent: true` and `withDocuments: true`.",
    "Read each page it lists in `documents` with work_read_document, with `item` `<ref>` and that page's `url`, and not with another tool.",
    `Propose the child items with work_propose_items, with \`sourceId\` \`<source-id>\` and \`parent\` \`<item-id>\`. ${WORK_BREAKDOWN_RULE} Put each item's acceptance criteria in its body, and use \`after\` only for real dependencies.`,
    "Pass them as `items`, each with a `title`, a `body`, an optional `type` and an optional `after`, the 1-based positions in `items` of the items it depends on.",
    "When the tracker has several types (work_read lists them in `childTypes`) and its default is not the right one, give the item a `type`.",
    "When work_read says `takesEstimate: true`, give each item an `estimate` of the work for one developer, a Jira duration such as `4h` or `1d 4h`.",
    "Never invent requirements: put open questions in your reply, not in an item.",
    "Create nothing, change no file, leave the item's status alone and post no comment. End your turn after proposing.",
  ].join(" "),
};

const ITEM_TEMPLATE_RULE =
  "Write each proposed item's body in this format, filled in for that item. This format replaces any other ticket format you know of. Leave out a section that has nothing true to say rather than inventing it.";

/** A labelled source of the item's Jira project: the label and its Foredeck project's title. */
export interface WorkPromptRepository {
  readonly label: string;
  readonly projectTitle: string;
}

/** Only a Jira project split across two or more labelled sources names its repositories. */
const repositoriesText = (repositories: ReadonlyArray<WorkPromptRepository>): string | null =>
  repositories.length < 2
    ? null
    : [
        "This Jira project is split across repositories, each named by a label (label: Foredeck project), this item's first:",
        ...repositories.map((repository) => `- ${repository.label}: ${repository.projectTitle}`),
        "Give each proposed item, in its `labels`, the label of the repository it changes, and split an item that changes two.",
      ].join("\n");

const field = (label: string, value: string | null | undefined): string | null =>
  value === null || value === undefined || value.length === 0 ? null : `${label}: ${value}`;

/**
 * The prompt for a thread started from `item`. `directory` is the Markdown source's directory,
 * whose frontmatter the thread must not edit in its worktree.
 */
export const renderWorkPrompt = (input: {
  readonly item: WorkPromptItem;
  readonly mode: WorkThreadMode;
  readonly directory?: string | undefined;
  readonly extra?: string | undefined;
  /** The labelled sources of the item's Jira project, its own first. */
  readonly repositories?: ReadonlyArray<WorkPromptRepository> | undefined;
  /** The item template of the item's source, which a Break down writes each body in. */
  readonly itemTemplate?: string | undefined;
}): string => {
  const { item, mode } = input;
  const header = [
    `Work item ${item.key} (${item.nativeType === undefined ? item.kind : `${item.kind} ${item.nativeType.name}`}): ${item.title}`,
    field("Link", item.url),
    field("File", item.locator),
    field("Status", item.nativeStatus?.name ?? item.status),
    field("Priority", item.priority),
    field("Labels", item.labels.join(", ")),
    field("Assignee", item.assignee?.label),
    field(
      "Parent",
      item.parentSummary === undefined
        ? item.parent
        : `${item.parentSummary.key} ${item.parentSummary.title}`,
    ),
    field("Blocked by", item.blockedBy.join(", ")),
  ].filter((line): line is string => line !== null);

  const body = truncateText(item.body, PROMPT_BODY_MAX_CHARS);
  const sections = [header.join("\n")];
  if (body.text.trim().length > 0) {
    sections.push(
      `Description:\n${body.text}${body.truncated || item.bodyTruncated ? "\n[description truncated; read the rest with work_read]" : ""}`,
    );
  }
  const recent = item.comments.slice(-PROMPT_COMMENTS_MAX);
  if (recent.length > 0) {
    sections.push(
      `Recent comments:\n${recent
        .map((comment) => {
          const text = truncateText(comment.body, PROMPT_COMMENT_MAX_CHARS);
          return `- ${comment.author?.label ?? "unknown"} (${comment.createdAt}): ${text.text}${text.truncated ? " [truncated]" : ""}`;
        })
        .join("\n")}`,
    );
  }
  sections.push(`work-item: ${workItemRefString(item.ref)}`);
  const closing = mode === "implement" ? workItemClosingLine(item) : null;
  sections.push(
    `${MODE_INSTRUCTIONS[mode]
      .replace("<key>", item.key)
      .replaceAll("<ref>", workItemRefString(item.ref))
      .replace("<source-id>", item.ref.sourceId)
      .replace("<item-id>", item.ref.itemId)}${
      closing === null
        ? ""
        : ` Put the line \`${closing}\` in the pull request's description, so the fix is linked to the issue.`
    }`,
  );
  const repositories = mode === "breakdown" ? repositoriesText(input.repositories ?? []) : null;
  if (repositories !== null) sections.push(repositories);
  if (mode === "breakdown" && input.itemTemplate !== undefined) {
    sections.push(`${ITEM_TEMPLATE_RULE}\n\n${input.itemTemplate}`);
  }
  sections.push(
    [
      "Work tools:",
      "- Read the item again with work_read only when told it changed.",
      // A Break down thread posts no comment, and only Implement moves the item.
      ...(mode === "breakdown" ? [] : ["- Report progress at milestones with work_comment."]),
      ...(mode === "implement"
        ? [
            "- Change its status with work_set_status: in_progress when you start, done only after verification.",
          ]
        : []),
      ...(input.directory === undefined
        ? []
        : [
            `- Do not edit the frontmatter of \`${input.directory}/*.md\` in your worktree; the \`work_*\` tools write the canonical copy.`,
          ]),
    ].join("\n"),
  );
  if (input.extra !== undefined && input.extra.trim().length > 0) sections.push(input.extra);
  return sections.join("\n\n");
};

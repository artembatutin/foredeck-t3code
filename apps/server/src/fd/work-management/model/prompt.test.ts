import { describe, expect, it } from "@effect/vitest";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { namesAiTool } from "@t3tools/shared/fd/publishedNames";

import { WORK_BREAKDOWN_RULE, WORK_ITEM_SIZE_RULE } from "../index.ts";
import {
  PROMPT_COMMENTS_MAX,
  renderWorkPrompt,
  workBranchName,
  workThreadTitle,
  type WorkPromptItem,
} from "./prompt.ts";

const sourceId = WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4");

const item = (overrides: Partial<WorkPromptItem> = {}): WorkPromptItem => ({
  ref: { sourceId, itemId: WorkItemId.make("fd-7k3qa2") },
  kind: "markdown",
  key: "fd-7k3qa2",
  title: "Add Jira sync",
  status: "todo",
  nativeStatus: null,
  blocked: false,
  priority: "high",
  labels: ["work", "jira"],
  assignee: null,
  parent: null,
  blockedBy: [],
  url: null,
  updatedAt: null,
  revision: "sha256:1",
  invalid: null,
  body: "Map ADF to Markdown.",
  bodyTruncated: false,
  bodyFidelity: "exact",
  comments: [],
  commentsTruncated: false,
  children: [],
  blocking: [],
  transitions: [],
  locator: ".foredeck/work/fd-7k3qa2-add-jira-sync.md",
  ...overrides,
});

describe("workBranchName", () => {
  it("keys each source the way a branch can carry it, under the neutral prefix", () => {
    expect(workBranchName(item())).toBe("feature/fd-7k3qa2-add-jira-sync");
    expect(
      workBranchName(
        item({ kind: "github", ref: { sourceId, itemId: WorkItemId.make("123") }, key: "#123" }),
      ),
    ).toBe("feature/gh-123-add-jira-sync");
    expect(
      workBranchName(item({ kind: "jira", ref: { sourceId, itemId: WorkItemId.make("PROJ-12") } })),
    ).toBe("feature/PROJ-12-add-jira-sync");
  });

  it("bounds the slug and drops characters a branch cannot use", () => {
    const name = workBranchName(item({ title: `Fix: "crash" on ~/path..${"x".repeat(80)}` }));
    expect(name).toMatch(/^feature\/fd-7k3qa2-[a-z0-9-]+$/);
    expect(name.length).toBeLessThanOrEqual("feature/fd-7k3qa2-".length + 40);
    expect(workBranchName(item({ title: "!!!" }))).toBe("feature/fd-7k3qa2");
  });

  it.each([
    ["Port the Claude adapter", "feature/fd-7k3qa2-port-the-adapter"],
    ["Fix GPT-4 and Codex output", "feature/fd-7k3qa2-fix-4-and-output"],
    ["Use the Cursor agent", "feature/fd-7k3qa2-use-the"],
    // Taking the middle name out joins the two around it into a product form.
    ["cursor claude agent export", "feature/fd-7k3qa2-export"],
    ["Claude", "feature/fd-7k3qa2"],
    ["OpenAI / Gemini", "feature/fd-7k3qa2"],
    // A word that only resembles a name, and the everyday cursor, stay.
    ["Paginate with a database cursor", "feature/fd-7k3qa2-paginate-with-a-database-cursor"],
    ["Thank Claudette", "feature/fd-7k3qa2-thank-claudette"],
  ])("omits prohibited names from the slug of %j", (title, expected) => {
    expect(workBranchName(item({ title }))).toBe(expected);
  });

  it.each([
    ["Made with Cursor", "feature/fd-7k3qa2"],
    ["Fix cursor.com connection", "feature/fd-7k3qa2-fix-connection"],
    ["See https://cursor.sh/docs", "feature/fd-7k3qa2-see-https-docs"],
    ["Export. Co-authored-by: Cursor <cursor@cursor.com>", "feature/fd-7k3qa2-export"],
    ["Export. Signed-off-by: Cursor", "feature/fd-7k3qa2-export"],
    ["Export. Signed-off-by:\n Cursor <editor@example.com>", "feature/fd-7k3qa2-export"],
    ["Export. Signed-off-by:\r\n\tCursor", "feature/fd-7k3qa2-export"],
    ["Export. Signed-off-by: Ada <ada@example.com> and Cursor", "feature/fd-7k3qa2-export"],
    ["Export. Co-authored-by : Cursor", "feature/fd-7k3qa2-export"],
    [
      "Export. Signed-off-by: Ada <ada@example.com>\n Co-authored-by: Cursor",
      "feature/fd-7k3qa2-export",
    ],
    ["Export. Helped-by: Cursor <e@example.com>", "feature/fd-7k3qa2-export"],
    ["Export. Suggested-by: Cursor <e@example.com>", "feature/fd-7k3qa2-export"],
    ["Export. Reported-by :\n Cursor", "feature/fd-7k3qa2-export"],
    ["Export. Made-with\t: Cursor", "feature/fd-7k3qa2-export"],
    ["Export. Made-with: Cursor", "feature/fd-7k3qa2-export"],
    ["Drafted using Cursor.", "feature/fd-7k3qa2"],
    ["Fix the crash using Cursor", "feature/fd-7k3qa2-fix-the-crash"],
    ["Port the Anysphere client", "feature/fd-7k3qa2-port-the-client"],
    ["Port to GPT4 and Claude3", "feature/fd-7k3qa2-port-to-and"],
  ])("omits what only the title shows is a product, in %j", (title, expected) => {
    expect(namesAiTool(title)).toBe(true);
    const name = workBranchName(item({ title }));
    expect(name).toBe(expected);
    expect(namesAiTool(name)).toBe(false);
  });

  it("omits what could only be a product in any case", () => {
    expect(workBranchName(item({ title: "made with cursor" }))).toBe("feature/fd-7k3qa2");
    expect(workBranchName(item({ title: "Ｃｕｒｓｏｒ.ｃｏｍ login" }))).toBe(
      "feature/fd-7k3qa2-login",
    );
  });

  it.each([
    ["Paginate with a database cursor", "paginate-with-a-database-cursor"],
    ["Move the cursor to the end", "move-the-cursor-to-the-end"],
    ["Cursor-based pagination", "cursor-based-pagination"],
    ["Paginate with Cursor-based tokens", "paginate-with-cursor-based-tokens"],
    ["Select text with the cursor", "select-text-with-the-cursor"],
    ["Use the built-in cursor", "use-the-built-in-cursor"],
    ["Pass the cursor in the request", "pass-the-cursor-in-the-request"],
    ["Support gptq weights", "support-gptq-weights"],
  ])("keeps ordinary wording in %j", (title, slug) => {
    expect(namesAiTool(title)).toBe(false);
    const name = workBranchName(item({ title }));
    expect(name).toBe(`feature/fd-7k3qa2-${slug}`);
    expect(namesAiTool(name)).toBe(false);
  });

  it("leaves no name the cut would make out of a longer word", () => {
    const padding = "x".repeat(33);
    expect(workBranchName(item({ title: `${padding} claudette` }))).toBe(
      `feature/fd-7k3qa2-${padding}`,
    );
  });
});

describe("renderWorkPrompt", () => {
  it("carries the item, its reference, the mode and the tool rules", () => {
    const prompt = renderWorkPrompt({
      item: item(),
      mode: "implement",
      directory: ".foredeck/work",
    });
    expect(prompt).toContain("Work item fd-7k3qa2 (markdown): Add Jira sync");
    expect(prompt).toContain("File: .foredeck/work/fd-7k3qa2-add-jira-sync.md");
    expect(prompt).toContain("Labels: work, jira");
    expect(prompt).toContain(`work-item: ${sourceId}:fd-7k3qa2`);
    expect(prompt).toContain("`<type>(<scope>): fd-7k3qa2 <summary>`");
    expect(prompt).not.toContain("titled `fd-7k3qa2:");
    expect(prompt).toContain("Do not edit the frontmatter of `.foredeck/work/*.md`");
    expect(prompt).not.toContain("Fixes ");
  });

  const STATUS_LINE = "Change its status with work_set_status";

  it("tells only an implementing thread to move the item", () => {
    expect(renderWorkPrompt({ item: item(), mode: "implement" })).toContain(STATUS_LINE);
    for (const mode of ["scope", "plan", "breakdown"] as const) {
      const prompt = renderWorkPrompt({ item: item(), mode });
      expect(prompt).not.toContain(STATUS_LINE);
      expect(prompt).not.toContain("in_progress");
    }
  });

  it("has a Break down thread propose children of the item and change nothing", () => {
    const prompt = renderWorkPrompt({
      item: item(),
      mode: "breakdown",
      directory: ".foredeck/work",
    });
    expect(prompt).toContain("Mode: break down.");
    expect(prompt).toContain(
      `Propose the child items with work_propose_items, with \`sourceId\` \`${sourceId}\` and \`parent\` \`fd-7k3qa2\`.`,
    );
    expect(prompt).toContain("acceptance criteria in its body");
    expect(prompt).toContain("`after` only for real dependencies");
    expect(prompt).toContain("Never invent requirements: put open questions in your reply");
    expect(prompt).toContain(
      "Create nothing, change no file, leave the item's status alone and post no comment. End your turn after proposing.",
    );
    // No line asks it to report on the item or open a pull request.
    expect(prompt).not.toContain("Report progress at milestones with work_comment");
    expect(prompt).not.toContain("pull request with a short Conventional title");
  });

  const OTHER_MODES = [
    [
      "scope",
      "Mode: scope. Investigate the item and reply with a plan, its risks and your confidence. Change no files. Post the plan once with work_comment.",
    ],
    [
      "plan",
      "Mode: plan. Write the implementation plan, then stop and ask before changing anything.",
    ],
    [
      "implement",
      "Mode: implement. Implement the item, verify it, and open exactly one pull request with a short Conventional title, `<type>(<scope>): fd-7k3qa2 <summary>`, whose body references the item. Never open a second pull request for it.",
    ],
  ] as const;

  it("gives a Break down thread the planning rule, and no other mode", () => {
    const prompt = renderWorkPrompt({ item: item(), mode: "breakdown" });
    expect(prompt).toContain(
      `parent\` \`fd-7k3qa2\`. ${WORK_BREAKDOWN_RULE} Put each item's acceptance criteria in its body`,
    );
    expect(prompt).not.toContain("small enough for one pull request");
    for (const [mode, text] of OTHER_MODES) {
      const other = renderWorkPrompt({ item: item(), mode });
      expect(other).toContain(text);
      expect(other).not.toContain(WORK_BREAKDOWN_RULE);
    }
  });

  it("asks a Break down for the fewest shippable items, with tests and docs inside them", () => {
    const prompt = renderWorkPrompt({ item: item(), mode: "breakdown" });
    expect(prompt).toContain(
      "Propose the fewest items that can each be reviewed and shipped on their own. Tests, documentation and schema or configuration steps are acceptance criteria of the item they serve, never items of their own. A contract is its own item only when someone outside the team must approve it before code can start; otherwise it is part of the first item that needs it. An item changes one deployable component.",
    );
    expect(prompt).not.toContain("server, web or mobile");
    expect(prompt).not.toContain("is its own item, which they come after");
    expect(prompt).not.toContain(WORK_ITEM_SIZE_RULE);
  });

  it("asks a Break down thread for an estimate when work_read says it is taken, and no other mode", () => {
    const prompt = renderWorkPrompt({ item: item(), mode: "breakdown" });
    expect(prompt).toContain(
      "its default is not the right one, give the item a `type`. When work_read says `takesEstimate: true`, give each item an `estimate` of the work for one developer, a Jira duration such as `4h` or `1d 4h`. Never invent requirements",
    );
    for (const [mode, text] of OTHER_MODES) {
      const other = renderWorkPrompt({ item: item(), mode });
      expect(other).toContain(text);
      expect(other).not.toContain("estimate");
    }
  });

  it("spells each Break down call with its arguments, keeping the mode's rules", () => {
    const prompt = renderWorkPrompt({ item: item(), mode: "breakdown" });
    const ref = `${sourceId}:fd-7k3qa2`;
    expect(prompt).toContain(
      `Call work_read with \`item\` \`${ref}\`, \`withParent: true\` and \`withDocuments: true\`.`,
    );
    expect(prompt).toContain(
      `Read each page it lists in \`documents\` with work_read_document, with \`item\` \`${ref}\` and that page's \`url\`, and not with another tool.`,
    );
    expect(prompt).toContain(
      `Propose the child items with work_propose_items, with \`sourceId\` \`${sourceId}\` and \`parent\` \`fd-7k3qa2\`.`,
    );
    expect(prompt).toContain(
      "Pass them as `items`, each with a `title`, a `body`, an optional `type` and an optional `after`, the 1-based positions in `items` of the items it depends on.",
    );
    expect(prompt).toContain("its default is not the right one, give the item a `type`.");
    expect(prompt).toContain(
      "Read the item, and its parent and linked documents where work_read offers them. Look at the code only as far as the split needs.",
    );
    expect(prompt).toContain(
      "Create nothing, change no file, leave the item's status alone and post no comment. End your turn after proposing.",
    );
    expect(prompt).not.toContain("<ref>");

    for (const [mode, text] of OTHER_MODES) {
      const other = renderWorkPrompt({ item: item(), mode });
      expect(other).toContain(text);
      expect(other).not.toContain("work_read_document");
      expect(other).not.toContain("work_propose_items");
      expect(other).not.toContain("withDocuments");
    }
  });

  it("writes the parent line as its key and title", () => {
    const epic = item({
      kind: "jira",
      key: "PROJ-12",
      ref: { sourceId, itemId: WorkItemId.make("PROJ-12") },
      parent: WorkItemId.make("INIT-1"),
      parentSummary: {
        key: "INIT-1",
        title: "Revenue initiative",
        status: "in_progress",
        url: "https://acme.atlassian.net/browse/INIT-1",
        inSource: false,
      },
    });
    const prompt = renderWorkPrompt({ item: epic, mode: "plan" });
    expect(prompt).toContain("\nParent: INIT-1 Revenue initiative\n");
    expect(
      renderWorkPrompt({ item: item({ parent: WorkItemId.make("fd-aaaaaa") }), mode: "plan" }),
    ).toContain("\nParent: fd-aaaaaa\n");
  });

  it("names a tracker's own issue type in the header line", () => {
    const epic = item({
      kind: "jira",
      key: "PROJ-12",
      ref: { sourceId, itemId: WorkItemId.make("PROJ-12") },
      nativeType: { id: "10000", name: "Epic" },
    });
    const [header] = renderWorkPrompt({ item: epic, mode: "plan" }).split("\n");
    expect(header).toBe("Work item PROJ-12 (jira Epic): Add Jira sync");
  });

  it("asks an implementing thread to name the Sentry issue its pull request fixes", () => {
    const sentry = item({ kind: "sentry", key: "WEB-1A2" });
    expect(renderWorkPrompt({ item: sentry, mode: "implement" })).toContain(
      "Put the line `Fixes WEB-1A2` in the pull request's description",
    );
    // A thread that only scopes or plans opens no pull request.
    expect(renderWorkPrompt({ item: sentry, mode: "plan" })).not.toContain("Fixes WEB-1A2");
  });

  it("keeps only recent comments and appends the owner's text", () => {
    const comments = Array.from({ length: PROMPT_COMMENTS_MAX + 3 }, (_, index) => ({
      id: `c${index}`,
      author: { id: "a", label: "Ann" },
      body: `comment ${index}`,
      createdAt: "2026-10-20T10:00:00.000Z",
      updatedAt: null,
    }));
    const prompt = renderWorkPrompt({
      item: item({ comments }),
      mode: "scope",
      extra: "Focus on the API.",
    });
    expect(prompt).not.toContain("comment 2\n");
    expect(prompt).toContain(`comment ${PROMPT_COMMENTS_MAX + 2}`);
    expect(prompt).toContain("Change no files");
    expect(prompt.endsWith("Focus on the API.")).toBe(true);
    expect(prompt).not.toContain("frontmatter");
  });
});

describe("renderWorkPrompt for a Jira project split across repositories", () => {
  const jiraItem = item({
    kind: "jira",
    ref: { sourceId, itemId: WorkItemId.make("PROJ-7") },
    key: "PROJ-7",
  });
  const two = [
    { label: "repo-web", projectTitle: "Web app" },
    { label: "repo-api", projectTitle: "API server" },
  ];
  const REPOSITORIES =
    "This Jira project is split across repositories, each named by a label (label: Foredeck project), this item's first:\n- repo-web: Web app\n- repo-api: API server\nGive each proposed item, in its `labels`, the label of the repository it changes, and split an item that changes two.";

  it("lists every labelled source, this one first, and asks for one label per item", () => {
    const prompt = renderWorkPrompt({ item: jiraItem, mode: "breakdown", repositories: two });
    expect(prompt).toContain(REPOSITORIES);
    expect(prompt.indexOf("Mode: break down.")).toBeLessThan(prompt.indexOf(REPOSITORIES));
    expect(prompt.indexOf(REPOSITORIES)).toBeLessThan(prompt.indexOf("Work tools:"));
  });

  it("keeps today's text with one labelled source or none", () => {
    const plain = renderWorkPrompt({ item: jiraItem, mode: "breakdown" });
    expect(plain).not.toContain("split across repositories");
    expect(
      renderWorkPrompt({ item: jiraItem, mode: "breakdown", repositories: two.slice(0, 1) }),
    ).toBe(plain);
    expect(renderWorkPrompt({ item: jiraItem, mode: "breakdown", repositories: [] })).toBe(plain);
  });

  it("never lists them in another mode", () => {
    for (const mode of ["scope", "plan", "implement"] as const) {
      expect(renderWorkPrompt({ item: jiraItem, mode, repositories: two })).toBe(
        renderWorkPrompt({ item: jiraItem, mode }),
      );
    }
  });
});

describe("renderWorkPrompt with the source's item template", () => {
  const TEMPLATE =
    "## Requirement / Expectation\n\n## Acceptance criteria\n\n- [ ] \n\n## Technical Notes";
  const RULE =
    "Write each proposed item's body in this format, filled in for that item. This format replaces any other ticket format you know of. Leave out a section that has nothing true to say rather than inventing it.";

  it("has a Break down write each body in the template, after the mode's rules", () => {
    const prompt = renderWorkPrompt({ item: item(), mode: "breakdown", itemTemplate: TEMPLATE });
    expect(prompt).toContain(`${RULE}\n\n${TEMPLATE}`);
    expect(prompt.indexOf("Mode: break down.")).toBeLessThan(prompt.indexOf(RULE));
    expect(prompt.indexOf(TEMPLATE)).toBeLessThan(prompt.indexOf("Work tools:"));
  });

  it("keeps today's Break down prompt without a template", () => {
    const plain = renderWorkPrompt({ item: item(), mode: "breakdown" });
    expect(renderWorkPrompt({ item: item(), mode: "breakdown", itemTemplate: undefined })).toBe(
      plain,
    );
    expect(plain).toMatchInlineSnapshot(`
      "Work item fd-7k3qa2 (markdown): Add Jira sync
      File: .foredeck/work/fd-7k3qa2-add-jira-sync.md
      Status: todo
      Priority: high
      Labels: work, jira

      Description:
      Map ADF to Markdown.

      work-item: 6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4:fd-7k3qa2

      Mode: break down. Split the item into child items for the owner to review. Read the item, and its parent and linked documents where work_read offers them. Look at the code only as far as the split needs. Call work_read with \`item\` \`6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4:fd-7k3qa2\`, \`withParent: true\` and \`withDocuments: true\`. Read each page it lists in \`documents\` with work_read_document, with \`item\` \`6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4:fd-7k3qa2\` and that page's \`url\`, and not with another tool. Propose the child items with work_propose_items, with \`sourceId\` \`6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4\` and \`parent\` \`fd-7k3qa2\`. Propose the fewest items that can each be reviewed and shipped on their own. Tests, documentation and schema or configuration steps are acceptance criteria of the item they serve, never items of their own. A contract is its own item only when someone outside the team must approve it before code can start; otherwise it is part of the first item that needs it. An item changes one deployable component. Put each item's acceptance criteria in its body, and use \`after\` only for real dependencies. Pass them as \`items\`, each with a \`title\`, a \`body\`, an optional \`type\` and an optional \`after\`, the 1-based positions in \`items\` of the items it depends on. When the tracker has several types (work_read lists them in \`childTypes\`) and its default is not the right one, give the item a \`type\`. When work_read says \`takesEstimate: true\`, give each item an \`estimate\` of the work for one developer, a Jira duration such as \`4h\` or \`1d 4h\`. Never invent requirements: put open questions in your reply, not in an item. Create nothing, change no file, leave the item's status alone and post no comment. End your turn after proposing.

      Work tools:
      - Read the item again with work_read only when told it changed."
    `);
  });

  it("never gives the template to another mode", () => {
    for (const mode of ["scope", "plan", "implement"] as const) {
      expect(renderWorkPrompt({ item: item(), mode, itemTemplate: TEMPLATE })).toBe(
        renderWorkPrompt({ item: item(), mode }),
      );
    }
  });
});

describe("workThreadTitle", () => {
  it("prefixes the key and fits the title limit", () => {
    expect(workThreadTitle(item())).toBe("fd-7k3qa2: Add Jira sync");
    expect(workThreadTitle(item({ title: "y".repeat(200) })).length).toBe(100);
  });
});

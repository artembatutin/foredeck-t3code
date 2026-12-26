#!/usr/bin/env node
// An eval script, not server code: it writes its results with node:fs.
// oxlint-disable effecttsgo/node-builtin-import -- Direct Node file access outside any Effect program.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";

// Loaded before the Work toolkit, as its tests do, so the MCP modules' import cycle resolves.
import "../../../../orchestration-v2/ThreadLaunchService.ts";
import { advertisedJsonSchema } from "../../../../mcp/advertisedJsonSchema.ts";
import { WorkToolkit } from "../../mcp/tools.ts";
import { renderWorkPrompt } from "../../model/prompt.ts";
import { cases, type Case } from "./cases.ts";
import { grade, type Proposed } from "./grade.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    model: { type: "string", multiple: true },
    case: { type: "string", multiple: true },
    samples: { type: "string", default: "2" },
    concurrency: { type: "string", default: "4" },
    baseline: { type: "string" },
  },
});
const apiKey = process.env.ANTHROPIC_API_KEY;
if (!values.out || !apiKey) throw new Error("Set ANTHROPIC_API_KEY and pass --out <directory>.");
const outDirectory = values.out;
const models = values.model ?? ["claude-sonnet-5-5"];
const selected = values.case ? cases.filter((entry) => values.case!.includes(entry.id)) : cases;

const sourceId = WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4");
const epic = (entry: Case) => ({
  ref: { sourceId, itemId: WorkItemId.make("ACME-100") },
  kind: "jira" as const,
  key: "ACME-100",
  title: entry.title,
  status: "todo" as const,
  nativeStatus: null,
  nativeType: { id: "10000", name: "Epic" },
  blocked: false,
  priority: null,
  labels: [],
  assignee: null,
  parent: null,
  blockedBy: [],
  url: null,
  updatedAt: null,
  revision: "1",
  invalid: null,
  body: entry.body,
  bodyTruncated: false,
  bodyFidelity: "exact" as const,
  comments: [],
  commentsTruncated: false,
  children: [],
  blocking: [],
  transitions: [],
});

const proposeTool = WorkToolkit.tools.work_propose_items;
const tools = [
  {
    name: "work_read",
    description: "Read a Work item, optionally with its parent and the pages it links.",
    input_schema: {
      type: "object",
      properties: {
        item: { type: "string" },
        withParent: { type: "boolean" },
        withDocuments: { type: "boolean" },
      },
      required: ["item"],
    },
  },
  {
    name: "work_read_document",
    description: "Read a page a Work item links, by its url.",
    input_schema: {
      type: "object",
      properties: { item: { type: "string" }, url: { type: "string" } },
      required: ["item", "url"],
    },
  },
  {
    name: proposeTool.name,
    description: Tool.getDescription(proposeTool) ?? "",
    input_schema: advertisedJsonSchema(proposeTool),
  },
];

const ApiResponse = Schema.Struct({
  content: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
  stop_reason: Schema.NullOr(Schema.String),
  usage: Schema.Struct({ input_tokens: Schema.Number, output_tokens: Schema.Number }),
});
const decodeResponse = Schema.decodeUnknownSync(Schema.fromJsonString(ApiResponse));
const encodeRow = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const post = Effect.fn("evaluateBreakDown.post")(function* (body: unknown) {
  const client = (yield* HttpClient.HttpClient).pipe(
    HttpClient.retryTransient({
      retryOn: "errors-and-responses",
      schedule: Schedule.exponential("2 seconds"),
      times: 6,
    }),
  );
  const url = yield* Config.String("T3CODE_EVAL_ANTHROPIC_URL").pipe(
    Config.withDefault("https://api.anthropic.com/v1"),
  );
  const response = yield* HttpClientRequest.post(`${url.replace(/\/+$/, "")}/messages`).pipe(
    HttpClientRequest.setHeaders({ "x-api-key": apiKey, "anthropic-version": "2023-06-01" }),
    HttpClientRequest.bodyJson(body),
    Effect.flatMap(client.execute),
  );
  const text = yield* response.text;
  if (response.status !== 200)
    return yield* Effect.die(new Error(`Model API ${response.status}: ${text}`));
  return decodeResponse(text);
});

const runSample = Effect.fn("evaluateBreakDown.sample")(function* (entry: Case, model: string) {
  const item = epic(entry);
  const prompt = renderWorkPrompt({ item, mode: "breakdown" });
  const messages: Array<{ role: string; content: unknown }> = [{ role: "user", content: prompt }];
  let proposed: ReadonlyArray<Proposed> | undefined;
  let tokens = 0;
  for (let step = 0; step < 8; step++) {
    const response = yield* post({
      model,
      max_tokens: 16_000,
      system:
        "You are a coding agent working in the repository of the service this Jira epic is for. Use the tools you are given.",
      messages,
      tools,
    });
    tokens += response.usage.input_tokens + response.usage.output_tokens;
    messages.push({ role: "assistant", content: response.content });
    const uses = response.content.filter((block) => block.type === "tool_use");
    if (uses.length === 0) break;
    messages.push({
      role: "user",
      content: uses.map((use) => {
        const input = use.input as { items?: ReadonlyArray<Proposed> };
        if (use.name === proposeTool.name) proposed = input.items;
        const content =
          use.name === "work_read"
            ? JSON.stringify({
                item,
                childTypes: ["Story", "Task"],
                takesEstimate: true,
                documents: [],
              })
            : use.name === "work_read_document"
              ? "This item links no pages."
              : "Proposed. The owner reviews the list in this thread.";
        return { type: "tool_result", tool_use_id: use.id, content };
      }),
    });
    if (proposed !== undefined) break;
  }
  return {
    ...grade(entry, proposed),
    items: proposed?.map((proposal) => proposal.title),
    tokens,
  };
});

const sampleSafely = (entry: Case, model: string, sample: number) =>
  runSample(entry, model).pipe(
    Effect.map((result) => ({ case: entry.id, kind: entry.kind, model, sample, ...result })),
    Effect.catchCause((cause) =>
      Effect.succeed({ case: entry.id, kind: entry.kind, model, sample, error: String(cause) }),
    ),
  );

type Row = Effect.Success<ReturnType<typeof sampleSafely>>;
const passed = (row: Row) => "pass" in row && row.pass;

const baseline: ReadonlyArray<{ case: string; model: string; pass?: boolean }> = values.baseline
  ? NodeFS.readFileSync(values.baseline, "utf8")
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => JSON.parse(line))
  : [];

const summary = await Effect.runPromise(
  Effect.gen(function* () {
    NodeFS.mkdirSync(outDirectory, { recursive: true });
    const samples = Number(values.samples);
    const pairs = models.flatMap((model) => selected.map((entry) => ({ model, entry })));
    const rows: Array<Row> = (yield* Effect.forEach(
      pairs.flatMap(({ model, entry }) =>
        Array.from({ length: samples }, (_, n) => ({ model, entry, n })),
      ),
      ({ model, entry, n }) => sampleSafely(entry, model, n),
      { concurrency: Number(values.concurrency) },
    )).slice();
    // A third sample settles a split.
    const splits = pairs.filter(({ model, entry }) => {
      const own = rows.filter((row) => row.model === model && row.case === entry.id);
      return own.length === 2 && own.some(passed) && !own.every(passed);
    });
    rows.push(
      ...(yield* Effect.forEach(splits, ({ model, entry }) => sampleSafely(entry, model, samples), {
        concurrency: Number(values.concurrency),
      })),
    );
    NodeFS.writeFileSync(
      NodePath.join(outDirectory, "results.ndjson"),
      rows.map((row) => encodeRow(row)).join("\n") + "\n",
    );

    const lines = [
      "| model | case | kind | passes | baseline | tokens |",
      "|---|---|---|---|---|---|",
    ];
    for (const { model, entry } of pairs) {
      const own = rows.filter((row) => row.model === model && row.case === entry.id);
      const before = baseline.filter((row) => row.model === model && row.case === entry.id);
      const tokens = own.reduce((sum, row) => sum + ("tokens" in row ? row.tokens : 0), 0);
      lines.push(
        `| ${model} | ${entry.id} | ${entry.kind} | ${own.filter(passed).length}/${own.length} | ${
          before.length === 0
            ? "-"
            : `${before.filter((row) => row.pass === true).length}/${before.length}`
        } | ${tokens} |`,
      );
    }
    const report = lines.join("\n") + "\n";
    NodeFS.writeFileSync(NodePath.join(outDirectory, "summary.md"), report);
    return report;
  }).pipe(Effect.provide(FetchHttpClient.layer)),
);
process.stdout.write(summary);

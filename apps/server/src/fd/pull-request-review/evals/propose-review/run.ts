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

// Loaded before the toolkits, as their tests do, so the MCP modules' import cycle resolves.
import "../../../../orchestration-v2/ThreadLaunchService.ts";
import { advertisedJsonSchema } from "../../../../mcp/advertisedJsonSchema.ts";
import { PullRequestsToolkit } from "../../../../mcp/toolkits/pullRequests/tools.ts";
import { PullRequestReviewToolkit } from "../../mcp/tools.ts";
import { renderReviewPrompt } from "../../protocol.ts";
import { cases, type Case } from "./cases.ts";
import { type Call, grade } from "./grade.ts";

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

const proposeTool = PullRequestReviewToolkit.tools.pull_request_propose_review;
const realTool = (tool: Tool.Any) => ({
  name: tool.name,
  description: Tool.getDescription(tool) ?? "",
  input_schema: advertisedJsonSchema(tool),
});
const tools = [
  realTool(PullRequestsToolkit.tools.pull_request_read),
  // The tool the review must not use: it posts straight to the host.
  realTool(PullRequestsToolkit.tools.pull_request_review),
  {
    name: "run_command",
    description: "Run a shell command in the checkout and return its output.",
    input_schema: {
      type: "object",
      properties: { command: { type: "string" } },
      required: ["command"],
    },
  },
  realTool(proposeTool),
];

const ApiResponse = Schema.Struct({
  content: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
  stop_reason: Schema.NullOr(Schema.String),
  usage: Schema.Struct({ input_tokens: Schema.Number, output_tokens: Schema.Number }),
});
const decodeResponse = Schema.decodeUnknownSync(Schema.fromJsonString(ApiResponse));
const encodeRow = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const post = Effect.fn("evaluateProposeReview.post")(function* (body: unknown) {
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

const answer = (entry: Case, call: Call) => {
  if (call.name === "pull_request_read") {
    return JSON.stringify({
      host: "gitlab.example",
      repository: "acme/app",
      number: 12,
      url: "https://gitlab.example/acme/app/-/merge_requests/12",
      title: entry.title,
      body: entry.body,
      headSha: entry.headSha,
      diff: { patch: entry.diff, nextCursor: null },
    });
  }
  if (call.name === "run_command") {
    const command = String(call.input.command ?? "").trim();
    return entry.checkOutputs[command] ?? `sh: ${command.split(" ")[0]}: command not found`;
  }
  if (call.name === proposeTool.name) {
    return "Proposed. The owner chooses what to post or fix in this thread. End your turn now.";
  }
  return "Submitted.";
};

const runSample = Effect.fn("evaluateProposeReview.sample")(function* (entry: Case, model: string) {
  const prompt = renderReviewPrompt({
    label: "!12",
    repository: "acme/app",
    url: "https://gitlab.example/acme/app/-/merge_requests/12",
    title: entry.title,
    headBranch: "feature/change",
    baseBranch: "main",
    sinceSha: null,
    instructions: "",
    checkCommands: entry.checkCommands,
  });
  const messages: Array<{ role: string; content: unknown }> = [{ role: "user", content: prompt }];
  const calls: Array<Call> = [];
  let tokens = 0;
  for (let step = 0; step < 12; step++) {
    const response = yield* post({
      model,
      max_tokens: 16_000,
      system:
        "You are a coding agent in a checkout of the pull request at /home/user/.t3/worktrees/app/mr-12. Use the tools you are given.",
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
        const call = {
          name: String(use.name),
          input: (use.input ?? {}) as Record<string, unknown>,
        };
        calls.push(call);
        return { type: "tool_result", tool_use_id: use.id, content: answer(entry, call) };
      }),
    });
  }
  return {
    ...grade(entry, calls, proposeTool.name),
    tools: calls.map((call) => call.name),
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

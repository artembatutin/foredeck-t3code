import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { CodeQualityUnavailable } from "../errors.ts";

/**
 * The parts of SonarQube's answers this feature reads. Every field a server version may leave
 * out is optional, and SonarQube Server and Cloud both decode: Cloud still answers with
 * `periods` where Server answers with `period`, and neither is relied on beyond that.
 */

const Text = Schema.optional(Schema.String);
const Scalar = Schema.optional(Schema.Union([Schema.String, Schema.Number]));
const Count = Schema.optional(Schema.Number);

const ProjectStatusJson = Schema.Struct({
  projectStatus: Schema.Struct({
    status: Schema.String,
    conditions: Schema.optional(
      Schema.Array(
        Schema.Struct({
          status: Text,
          metricKey: Schema.String,
          comparator: Text,
          errorThreshold: Scalar,
          actualValue: Scalar,
        }),
      ),
    ),
  }),
});

const AnalysedJson = { analysisDate: Text, commit: Schema.optional(Schema.Struct({ sha: Text })) };

const PullRequestsJson = Schema.Struct({
  pullRequests: Schema.Array(Schema.Struct({ key: Schema.String, branch: Text, ...AnalysedJson })),
});

const BranchesJson = Schema.Struct({
  branches: Schema.Array(Schema.Struct({ name: Schema.String, ...AnalysedJson })),
});

const TextRangeJson = Schema.Struct({ startLine: Count, endLine: Count });

export const IssueJson = Schema.Struct({
  key: Schema.String,
  rule: Schema.String,
  severity: Text,
  component: Schema.String,
  line: Count,
  textRange: Schema.optional(TextRangeJson),
  message: Text,
  status: Text,
  resolution: Text,
  issueStatus: Text,
  impacts: Schema.optional(
    Schema.Array(Schema.Struct({ softwareQuality: Schema.String, severity: Schema.String })),
  ),
  flows: Schema.optional(
    Schema.Array(
      Schema.Struct({
        locations: Schema.optional(
          Schema.Array(
            Schema.Struct({
              component: Text,
              textRange: Schema.optional(TextRangeJson),
              msg: Text,
            }),
          ),
        ),
      }),
    ),
  ),
  transitions: Schema.optional(Schema.Array(Schema.String)),
  updateDate: Text,
  comments: Schema.optional(
    Schema.Array(
      Schema.Struct({ key: Schema.String, login: Text, markdown: Text, createdAt: Text }),
    ),
  ),
});
export type IssueJson = typeof IssueJson.Type;

const IssuesJson = Schema.Struct({
  paging: Schema.optional(Schema.Struct({ total: Count })),
  total: Count,
  issues: Schema.Array(IssueJson),
  components: Schema.optional(Schema.Array(Schema.Struct({ key: Schema.String, path: Text }))),
  rules: Schema.optional(Schema.Array(Schema.Struct({ key: Schema.String, name: Text }))),
});

const SourceLinesJson = Schema.Struct({
  sources: Schema.Array(
    Schema.Struct({
      line: Schema.Number,
      lineHits: Count,
      conditions: Count,
      coveredConditions: Count,
      isNew: Schema.optional(Schema.Boolean),
    }),
  ),
});

const MeasureValue = Schema.Struct({ value: Scalar });
const ComponentTreeJson = Schema.Struct({
  paging: Schema.optional(Schema.Struct({ total: Count })),
  components: Schema.Array(
    Schema.Struct({
      key: Schema.String,
      path: Text,
      measures: Schema.optional(
        Schema.Array(
          Schema.Struct({
            metric: Schema.String,
            value: Scalar,
            period: Schema.optional(MeasureValue),
            periods: Schema.optional(Schema.Array(MeasureValue)),
          }),
        ),
      ),
    }),
  ),
});

const RuleJson = Schema.Struct({
  rule: Schema.Struct({
    key: Schema.String,
    name: Text,
    descriptionSections: Schema.optional(
      Schema.Array(Schema.Struct({ key: Schema.String, content: Text })),
    ),
    htmlDesc: Text,
    mdDesc: Text,
  }),
});

const ValidJson = Schema.Struct({ valid: Schema.Boolean });

/** Decodes an answer, or fails as an answer this build cannot read. */
const answer =
  <A>(decode: (body: string) => Option.Option<A>, operation: string) =>
  (body: string): Effect.Effect<A, CodeQualityUnavailable> =>
    Effect.fromOption(decode(body)).pipe(
      Effect.mapError(
        () =>
          // oxlint-disable-next-line t3code/require-error-cause -- an empty Option carries nothing to keep.
          new CodeQualityUnavailable({
            detail: `SonarQube answered ${operation} in a form this version cannot read.`,
          }),
      ),
    );

export const decodeProjectStatus = answer(
  Schema.decodeOption(Schema.fromJsonString(ProjectStatusJson)),
  "the quality gate",
);
export const decodePullRequests = answer(
  Schema.decodeOption(Schema.fromJsonString(PullRequestsJson)),
  "the pull request list",
);
export const decodeBranches = answer(
  Schema.decodeOption(Schema.fromJsonString(BranchesJson)),
  "the branch list",
);
export const decodeIssues = answer(
  Schema.decodeOption(Schema.fromJsonString(IssuesJson)),
  "the issue search",
);
export const decodeSourceLines = answer(
  Schema.decodeOption(Schema.fromJsonString(SourceLinesJson)),
  "the source lines",
);
export const decodeComponentTree = answer(
  Schema.decodeOption(Schema.fromJsonString(ComponentTreeJson)),
  "the coverage measures",
);
export const decodeRule = answer(Schema.decodeOption(Schema.fromJsonString(RuleJson)), "the rule");
export const decodeValid = answer(
  Schema.decodeOption(Schema.fromJsonString(ValidJson)),
  "the token check",
);

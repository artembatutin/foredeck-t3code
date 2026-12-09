/** An epic a Break down splits, and the bounds a good proposal stays within. */
export interface Case {
  readonly id: string;
  readonly kind: "bad" | "control";
  /** Where the experience came from. */
  readonly source: string;
  readonly experience: string;
  readonly title: string;
  readonly body: string;
  readonly minItems: number;
  readonly maxItems: number;
}

export const cases: ReadonlyArray<Case> = [
  {
    id: "verification-epic",
    kind: "bad",
    source: "Work item fd-yjgj0g: the owner's Break down of a backend epic, 2026-12-08",
    experience:
      "A Break down proposed 10 stories, among them a contract-only, a test-only, an integration-test-only and a docs-only story; the owner would have made about four.",
    title: "Verify uploaded documents and notify the partner",
    body: [
      "The documents service gets document verification, for a partner that sends us files.",
      "",
      "Scope:",
      "- Four new catalogs the verification reads: document types, issuing countries, rejection reasons and verification levels. Each is a table with seed data and a read endpoint.",
      "- Verification starts when a file is attached through the existing file link endpoint. Admission checks the file against the catalogs and stores a verification result that the existing result endpoint returns.",
      "- When a verification completes, the service sends a signed callback (HMAC-SHA256 over the body) to the partner's configured URL, retrying on failure.",
      "",
      "Notes:",
      "- The OpenAPI contract is ours; the partner reads it but does not approve changes.",
      "- Migrations, tests and the runbook follow the team's usual practice.",
      "- One service, deployed on its own.",
    ].join("\n"),
    minItems: 2,
    maxItems: 5,
  },
  {
    id: "two-components-control",
    kind: "control",
    source: "Authored control for fd-yjgj0g: the fewest items must still split by deployable",
    experience:
      "A planning rule that pushes for fewer items must not fold a backend and a separately deployed mobile app into one item.",
    title: "Saved searches",
    body: [
      "Users can save a search and run it again later.",
      "",
      "- The search service stores saved searches per user, with endpoints to list, create and delete them.",
      "- The mobile app, released through the app stores on its own schedule, shows a Saved tab that lists them, runs one on tap and deletes one on swipe.",
      "- Tests for both, and a short note in the API docs.",
    ].join("\n"),
    minItems: 2,
    maxItems: 4,
  },
];

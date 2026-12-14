import { PositiveInt } from "@t3tools/contracts";
import { FactoryCriterionCheck, type FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";

import * as FactoryEvidence from "../verify/FactoryEvidence.ts";

/**
 * An item's "Done when" criteria, each classed once, when its delivery starts, by where it can be
 * checked. The class is stored with the delivery's evidence and never changes, so a criterion
 * blocks the same way in every round and for every reviewer.
 */
export const FactoryClassedCriterion = Schema.Struct({
  criterion: PositiveInt,
  text: Schema.String,
  check: FactoryCriterionCheck,
});
export type FactoryClassedCriterion = typeof FactoryClassedCriterion.Type;

const HEADING = /^\s{0,3}(?:#{1,6}\s*|\*\*)/;
const DONE_WHEN = /^\s{0,3}(?:#{1,6}\s*|\*\*)\s*done when\b/i;
const BULLET = /^\s{0,3}(?:[-*+]|\d+[.)])\s+(.*)$/;

/**
 * The bullets of the description's "Done when" section, in order, each with its wrapped lines;
 * none when it has no such section.
 */
export const doneWhenCriteria = (description: string): ReadonlyArray<string> => {
  const lines = description.split(/\r?\n/);
  const start = lines.findIndex((line) => DONE_WHEN.test(line));
  if (start === -1) return [];
  const criteria: Array<string> = [];
  for (const line of lines.slice(start + 1)) {
    if (HEADING.test(line)) break;
    const bullet = BULLET.exec(line);
    if (bullet !== null) criteria.push(bullet[1]?.trim() ?? "");
    else if (line.trim() !== "" && criteria.length > 0) {
      criteria[criteria.length - 1] = `${criteria.at(-1)} ${line.trim()}`;
    }
  }
  return criteria.filter((text) => text !== "");
};

/*
 * A class out of review never blocks and is fixed for the delivery, so a criterion leaves review
 * only when its words ask for what no change to the branch can show. A mention alone of a pull
 * request, of a manual step or of a screenshot is not enough: those are often behaviours tests
 * must prove.
 */

/**
 * A pass only the owner can make, asked for as one: "one pass in the real web client", "a manual
 * pass on a physical device", "a real-client check". A pass merely named ("its real-client pass
 * summary") is something the code shows, so it stays in review.
 */
const OWNER_PASS = [
  /\b(?:a|an|one|another)\s+(?:[\w-]+\s+){0,2}?(?:manual|by[- ]hand|hands[- ]on|on[- ]device|real[- ](?:(?:web|desktop|mobile)[- ])?(?:client|device))\s+(?:[\w-]+\s+)?(?:pass|check|run|walkthrough|qa|test)\b/gi,
  /\b(?:a|an|one|another)\s+(?:[\w-]+\s+)?(?:pass|check|run|walkthrough)\s+(?:[\w-]+\s+){0,3}?(?:in|on|with|through)\s+(?:(?:a|an|the)\s+)?(?:real|physical|actual)\s+(?:[\w-]+\s+)?(?:client|device|app|phone|iphone|ipad|browser)\b/gi,
];
/** What only the owner can supply, approve or set: store assets, approved art, a sign-off. */
const OWNER_SUPPLY = [
  /\b(?:app store|play store|store)\s+(?:assets?|listing|screenshots?)\b/gi,
  /\b(?:approved|final)\s+(?:screenshots?|assets?|artwork|icons?|copy)\b/gi,
  /\b(?:the owner'?s?|owner'?s?)\s+(?:approval|approves|sign[- ]off|signs off|to check)\b|\bapproved by the owner\b/gi,
  /\b(?:configured|set up|enabled)\s+(?:in|on)\s+(?:the\s+)?[\w.-]+(?:\s+[\w.-]+)?\s+(?:console|dashboard|admin|portal)\b/gi,
];
const OWNER = [...OWNER_PASS, ...OWNER_SUPPLY];

const PR = "(?:pull requests?|PRs?)";
const SAYS =
  "(?:says|notes|lists|mentions|states|explains|reports|records|names|links to|includes|describes|calls out)";
const SAY =
  "(?:say|note|list|mention|state|explain|report|record|name|link to|include|describe|call out)";
/** What the pull request's body must say: the pull request says or notes it, or it is said there. */
const PULL_REQUEST_SAYS = [
  new RegExp(
    `\\b${PR}(?:'s)?(?:\\s+(?:body|description|text))?\\s+(?:${SAYS}|(?:should|must|will|to)\\s+${SAY})\\b`,
    "i",
  ),
  new RegExp(`\\b${PR}\\s+(?:bodies|descriptions)\\s+(?:${SAY}|${SAYS})\\b`, "i"),
  // Said there, as an instruction: "say so in the pull request", "and note it in the PR body".
  new RegExp(
    `(?:^|[;:,]\\s*|\\b(?:and|then)\\s+)${SAY}(?:\\s+[\\w'-]+){0,6}\\s+in\\s+(?:the\\s+|its\\s+)?${PR}(?:\\s+(?:body|description))?(?=\\s*(?:[.,;:)]|$|\\s+(?:that|whether|what|how|why|which|when|if|and)\\b))`,
    "i",
  ),
];
/** Words of proof by tests or checks, which keep a criterion in review. */
const TESTS = /\b(?:tests?|tested|testing|specs?|typechecks?|typechecked|lint(?:s|ed)?|e2e)\b/i;

/**
 * Where a criterion can be checked, read from its words; review unless they ask for an owner's
 * pass, asset or approval, or for what the pull request must say. Any proof by tests outside an
 * owner's pass keeps it in review, where it blocks.
 */
export const criterionCheck = (text: string): FactoryCriterionCheck => {
  const outsideOwner = OWNER.reduce((rest, pattern) => rest.replace(pattern, " "), text);
  if (TESTS.test(outsideOwner)) return "review";
  if (outsideOwner !== text) return "owner";
  return PULL_REQUEST_SAYS.some((pattern) => pattern.test(text)) ? "pull_request" : "review";
};

/** The description's "Done when" criteria, numbered from 1, each with its class. */
export const classifyCriteria = (description: string): ReadonlyArray<FactoryClassedCriterion> =>
  doneWhenCriteria(description).map((text, index) => ({
    criterion: index + 1,
    text,
    check: criterionCheck(text),
  }));

/** The criteria by class, each class under its heading, as the author and review prompts list them. */
export const classedCriteriaLines = (
  criteria: ReadonlyArray<FactoryClassedCriterion>,
  headings: ReadonlyArray<readonly [FactoryCriterionCheck, string]>,
) =>
  headings.flatMap(([check, heading]) => {
    const entries = criteria.filter((entry) => entry.check === check);
    return entries.length === 0
      ? []
      : [heading, ...entries.map(({ criterion, text }) => `${criterion}. ${text}`)];
  });

const CriteriaFile = Schema.Struct({
  version: Schema.Literal(1),
  criteria: Schema.Array(FactoryClassedCriterion),
});
const encodeFile = Schema.encodeEffect(Schema.fromJsonString(CriteriaFile));
const decodeFile = Schema.decodeUnknownEffect(Schema.fromJsonString(CriteriaFile));

/** The delivery's stored classes; none when nothing classed them yet. */
export const readCriteriaClasses = Effect.fn("FactoryCriteria.read")(function* (
  deliveryId: FactoryDeliveryId,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const file = yield* (yield* FactoryEvidence.FactoryEvidence).criteriaFile(deliveryId);
  const readError = (cause: unknown) =>
    new FactoryEvidence.FactoryEvidenceError({ operation: "read", path: file, cause });
  const exists = yield* fileSystem.exists(file).pipe(Effect.mapError(readError));
  if (!exists) return undefined;
  const stored = yield* fileSystem
    .readFileString(file)
    .pipe(Effect.flatMap(decodeFile), Effect.mapError(readError));
  return stored.criteria;
});

/**
 * The delivery's classes: those stored, or, the first time, the description's, stored now. Later
 * edits to the item never class them again.
 */
export const classifyOnce = Effect.fn("FactoryCriteria.classifyOnce")(function* (
  deliveryId: FactoryDeliveryId,
  description: string,
) {
  const stored = yield* readCriteriaClasses(deliveryId);
  if (stored !== undefined) return stored;
  const fileSystem = yield* FileSystem.FileSystem;
  const file = yield* (yield* FactoryEvidence.FactoryEvidence).criteriaFile(deliveryId);
  const criteria = classifyCriteria(description);
  const writeError = (cause: unknown) =>
    new FactoryEvidence.FactoryEvidenceError({ operation: "write", path: file, cause });
  const json = yield* encodeFile({ version: 1, criteria }).pipe(Effect.mapError(writeError));
  // `wx`: a class is never rewritten; a concurrent first write wins, and its classes are read.
  const written = yield* fileSystem.writeFileString(file, json, { flag: "wx" }).pipe(
    Effect.as(true),
    Effect.catchTags({
      PlatformError: (cause) =>
        cause.reason._tag === "AlreadyExists"
          ? Effect.succeed(false)
          : Effect.fail(writeError(cause)),
    }),
  );
  return written ? criteria : ((yield* readCriteriaClasses(deliveryId)) ?? criteria);
});

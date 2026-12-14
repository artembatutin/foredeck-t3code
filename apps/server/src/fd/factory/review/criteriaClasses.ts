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

/** What only the owner can check: a pass by hand or on a real client, assets, another service. */
const OWNER =
  /\breal[- ](?:web |desktop |mobile )?(?:client|device|app|phone|iphone|ipad|browser)|\bphysical device|\bby hand\b|\bmanual(?:ly)?\b|\bscreenshots?\b|\bstore (?:assets?|listing)|\bapp store\b|\bplay store\b|\bowner'?s? (?:approval|to check|checks?)\b|\bapproved by the owner\b|\bin (?:the )?(?:settings|dashboard|console) of\b/i;
/** What the pull request's body must say. */
const PULL_REQUEST = /\bpull request\b|\bPR\b/;

/** Where a criterion can be checked, read from its words; review unless they say otherwise. */
export const criterionCheck = (text: string): FactoryCriterionCheck =>
  OWNER.test(text) ? "owner" : PULL_REQUEST.test(text) ? "pull_request" : "review";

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

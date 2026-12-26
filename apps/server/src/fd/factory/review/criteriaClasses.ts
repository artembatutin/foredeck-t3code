import { PositiveInt } from "@t3tools/contracts/baseSchemas";
import { FactoryCriterionCheck, type FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";

import * as FactoryEvidence from "../verify/FactoryEvidence.ts";

/**
 * An item's criteria, each classed once, when its delivery starts, by where it can be checked.
 * The class is stored with the delivery's evidence and never changes, so a criterion blocks the
 * same way in every round and for every reviewer.
 */
export const FactoryClassedCriterion = Schema.Struct({
  criterion: PositiveInt,
  text: Schema.String,
  check: FactoryCriterionCheck,
});
export type FactoryClassedCriterion = typeof FactoryClassedCriterion.Type;

const HEADING = /^\s{0,3}(?:#{1,6}\s*|\*\*)/;
/** A section's lead: a heading, a bold lead, or the plain label followed by "." or ":". */
const label = (words: string) =>
  new RegExp(
    `^\\s{0,3}(?:(?:#{1,6}\\s*(?:\\*\\*)?|\\*\\*)\\s*(?:${words})\\b|(?:${words})\\s*[.:])`,
    "i",
  );
const DONE_WHEN = label("done when");
const WANTED = label("behaviou?r wanted|prove it(?:\\s+with)?");
const EXCLUDED = label("what not to require|after it ships(?:,?\\s*look at)?");
const SECTION = label("done when|behaviou?r wanted|prove it|what not to require|after it ships");
const BULLET = /^\s{0,3}(?:[-*+]|\d+[.)])\s+(.*)$/;

/** The lines of every section the lead matches, each section with its lead line first. */
const sections = (description: string, lead: RegExp): ReadonlyArray<ReadonlyArray<string>> => {
  const found: Array<Array<string>> = [];
  let current: Array<string> | undefined;
  for (const line of description.split(/\r?\n/)) {
    if (lead.test(line)) {
      current = [line];
      found.push(current);
    } else if (HEADING.test(line) || SECTION.test(line)) current = undefined;
    else current?.push(line);
  }
  return found;
};

/**
 * A section's bullets, each with its wrapped lines. A paragraph after the list, set off by a
 * blank line, closes it.
 */
const bullets = (lines: ReadonlyArray<string>): ReadonlyArray<string> => {
  const items: Array<string> = [];
  let open = false;
  let previousBlank = false;
  for (const line of lines) {
    const bullet = BULLET.exec(line);
    const blank = line.trim() === "";
    if (bullet !== null) {
      items.push(bullet[1]?.trim() ?? "");
      open = true;
    } else if (!blank) {
      if (open && (!previousBlank || /^\s/.test(line))) {
        items[items.length - 1] = `${items.at(-1)} ${line.trim()}`;
      } else open = false;
    }
    previousBlank = blank;
  }
  return items.filter((text) => text !== "");
};

/**
 * The item's criteria: the bullets of its "Done when" section when it has one, otherwise those of
 * its "Behavior wanted" and "Prove it" sections, headed or led in bold, in order, each with its
 * wrapped lines.
 */
export const itemCriteria = (description: string): ReadonlyArray<string> => {
  const doneWhen = sections(description, DONE_WHEN);
  return (doneWhen.length > 0 ? doneWhen.slice(0, 1) : sections(description, WANTED)).flatMap(
    (lines) => bullets(lines.slice(1)),
  );
};

const STOP_WORDS = new Set(
  "the and for with its not any are but nor this that from into onto than then when where which who whom whose what how why one all each every can may must should will was were been has have had does did done".split(
    " ",
  ),
);
const contentWords = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/[\s-]+/)
    .filter((word) => word.length > 2 && !STOP_WORDS.has(word))
    .map((word) => (word.length > 3 && word.endsWith("s") ? word.slice(0, -1) : word));

/**
 * An exclusion section's own lines: its lead paragraph, the paragraph under a `#` heading, and the
 * list that follows. The next paragraph after them ends it, since an item's closing instructions
 * usually follow with no heading of their own.
 */
const exclusionLines = (lines: ReadonlyArray<string>): ReadonlyArray<string> => {
  const kept = lines.slice(0, 1);
  let paragraphs = /^\s{0,3}#/.test(lines[0] ?? "") ? 0 : 1;
  let inList = false;
  let previousBlank = false;
  for (const line of lines.slice(1)) {
    const blank = line.trim() === "";
    if (!blank) {
      if (BULLET.test(line)) inList = true;
      else if (previousBlank && !(inList && /^\s/.test(line))) {
        if (inList || paragraphs > 0) break;
        paragraphs = 1;
      }
      kept.push(line);
    }
    previousBlank = blank;
  }
  return kept;
};

/**
 * What the item says its delivery must not be blocked on: each bullet and line of its "What not
 * to require" and "After it ships, look at" sections, lead lines included.
 */
const exclusions = (description: string): ReadonlyArray<ReadonlySet<string>> =>
  sections(description, EXCLUDED).flatMap((lines) =>
    exclusionLines(lines).map((line) => new Set(contentWords(BULLET.exec(line)?.[1] ?? line))),
  );

/**
 * Whether a criterion only repeats an exclusion: at least two content words, all found in one
 * excluded entry. A criterion that names tests stays a code criterion.
 */
const repeatsExclusion = (text: string, excluded: ReadonlyArray<ReadonlySet<string>>) => {
  const words = contentWords(text);
  return (
    words.length >= 2 &&
    !TESTS.test(text) &&
    excluded.some((entry) => words.every((word) => entry.has(word)))
  );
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

/**
 * The item's criteria, numbered from 1, each with its class; one that only repeats what the item
 * excludes is the owner's.
 */
export const classifyCriteria = (description: string): ReadonlyArray<FactoryClassedCriterion> => {
  const excluded = exclusions(description);
  return itemCriteria(description).map((text, index) => ({
    criterion: index + 1,
    text,
    check: repeatsExclusion(text, excluded) ? "owner" : criterionCheck(text),
  }));
};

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

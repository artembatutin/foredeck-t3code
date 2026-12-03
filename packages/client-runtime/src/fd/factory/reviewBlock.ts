import { FactoryIntegrateReview, type FactoryReview } from "@t3tools/contracts/fd/factory";
import { Option, Schema } from "effect";

// The integrate shape only widens the acceptance limit, so it decodes both kinds of review.
const decodeReview = Schema.decodeUnknownOption(FactoryIntegrateReview, {
  onExcessProperty: "error",
});

/** The review a fenced ```json block holds, or null when the text is not exactly one review. */
export function decodeFactoryReviewBlock(code: string): FactoryReview | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(code);
  } catch {
    return null;
  }
  return Option.getOrNull(decodeReview(parsed));
}

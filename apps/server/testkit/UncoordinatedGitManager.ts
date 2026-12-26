/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; partial layers still die on any method the case did not expect. */
import * as Layer from "effect/Layer";

import * as GitManager from "../src/git/GitManager.ts";

/** Runs checkout mutations as they come, for tests with no agent turn to coordinate them with. */
export const layer = Layer.mock(GitManager.GitManager)({
  withCheckoutMutation: (_input, effect) => effect,
});

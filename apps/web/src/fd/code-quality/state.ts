import {
  createCodeQualityCommands,
  createCodeQualityEnvironmentAtoms,
} from "@t3tools/client-runtime/fd/code-quality";

import { connectionAtomRuntime } from "../../connection/runtime";
import { pullRequestEnvironment } from "../../state/pullRequests";

/** Annotations refetch on the events a pull request's own checks and detail refetch on. */
export const codeQualityEnvironment = createCodeQualityEnvironmentAtoms(connectionAtomRuntime, {
  refreshTrigger: ({ environmentId }) =>
    pullRequestEnvironment.refreshes({ environmentId, input: {} }),
});
export const codeQualityCommands = createCodeQualityCommands(connectionAtomRuntime);

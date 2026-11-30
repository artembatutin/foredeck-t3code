import { createCodeQualityEnvironmentAtoms } from "@t3tools/client-runtime/fd/code-quality";

import { connectionAtomRuntime } from "../../connection/runtime";

export const codeQualityEnvironment = createCodeQualityEnvironmentAtoms(connectionAtomRuntime);

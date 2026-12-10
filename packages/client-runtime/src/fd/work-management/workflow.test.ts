import { describe, expect, it } from "@effect/vitest";
import {
  WORK_MANAGEMENT_CAPABILITY,
  WorkSourceId,
  workManagementSupport,
} from "@t3tools/contracts/fd/work-management";

import { workWorkflowQuery } from "./workflow.ts";

const sourceId = WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4");

describe("workWorkflowQuery", () => {
  it("asks this release's server for a source's workflow", () => {
    const support = workManagementSupport({ workManagement: WORK_MANAGEMENT_CAPABILITY });
    expect(workWorkflowQuery(support, sourceId)).toEqual({ sourceId });
  });

  it("answers undefined for a server that does not list the feature", () => {
    const older = workManagementSupport({
      workManagement: {
        ...WORK_MANAGEMENT_CAPABILITY,
        features: WORK_MANAGEMENT_CAPABILITY.features.filter(
          (feature) => feature !== "sources.workflow",
        ),
      },
    });
    expect(older).toBeDefined();
    expect(workWorkflowQuery(older, sourceId)).toBeUndefined();
    expect(workWorkflowQuery(undefined, sourceId)).toBeUndefined();
  });
});

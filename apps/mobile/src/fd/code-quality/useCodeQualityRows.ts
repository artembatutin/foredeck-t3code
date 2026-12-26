import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { useMemo } from "react";

import type { NativeReviewDiffData } from "../../features/review/nativeReviewDiffAdapter";
import { useEnvironmentQuery } from "../../state/query";
import { withCodeQualityRows } from "./rows";
import { codeQualityEnvironment } from "./state";

const PATH_LIMIT = 500;

/**
 * The pull request diff with SonarQube's open issues as read-only rows, asked for the files the
 * diff holds and only while `enabled`. A project without a connection gets its diff back as is.
 */
export function useCodeQualityRows(input: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly number: number;
  readonly data: NativeReviewDiffData;
  readonly enabled: boolean;
}): NativeReviewDiffData {
  const { data } = input;
  const paths = useMemo(
    () => [...new Set(data.files.map((file) => file.path))].sort().slice(0, PATH_LIMIT),
    [data.files],
  );
  const query = useEnvironmentQuery(
    input.enabled && paths.length > 0
      ? codeQualityEnvironment.annotations({
          environmentId: input.environmentId,
          input: { projectId: input.projectId, number: input.number, paths },
        })
      : null,
  );
  const files = query.data?.files;
  return useMemo(
    () => (files === undefined ? data : withCodeQualityRows(data, files)),
    [data, files],
  );
}

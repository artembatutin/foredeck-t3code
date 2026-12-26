import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";

import { useEnvironmentQuery } from "../../state/query";
import { type CodeQualityLineGroup, groupByLine, groupVersion } from "./annotations.logic";
import { codeQualityEnvironment } from "./state";

/** The server reads at most this many files' annotations in one request. */
const PATH_LIMIT = 500;

/**
 * SonarQube's issues and coverage for the files a pull request diff has loaded, and nothing for
 * any other file. Asked only while `enabled`, which the diff sets while it is open on the pull
 * request's head. A project without a connection, or a server that predates this, yields nothing.
 */
export function useCodeQualityAnnotations(input: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly number: number;
  readonly paths: ReadonlyArray<string>;
  readonly enabled: boolean;
}) {
  const paths = [...new Set(input.paths)].toSorted().slice(0, PATH_LIMIT);
  const query = useEnvironmentQuery(
    input.enabled && paths.length > 0
      ? codeQualityEnvironment.annotations({
          environmentId: input.environmentId,
          input: { projectId: input.projectId, number: input.number, paths },
        })
      : null,
  );
  const data = query.data ?? null;
  const byPath = new Map((data?.files ?? []).map((file) => [file.path, file] as const));
  return {
    canTriage: data?.canTriage === true,
    refresh: query.refresh,
    /** The groups to draw in one file, given which of its new-side lines the diff shows. */
    groupsFor: (
      path: string,
      isLineShown: (line: number) => boolean,
    ): ReadonlyArray<CodeQualityLineGroup> => {
      const file = byPath.get(path);
      return file === undefined ? [] : groupByLine(file, isLineShown);
    },
    groupVersion,
  };
}

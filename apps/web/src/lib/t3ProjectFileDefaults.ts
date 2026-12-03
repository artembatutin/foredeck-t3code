import {
  repositoryFileRequest,
  type RepositoryFileScope,
} from "@t3tools/client-runtime/fd/multirepo";
import {
  T3_PROJECT_FILE_NAME,
  type EnvironmentId,
  type ProjectReadFileResult,
  type T3ProjectFile,
} from "@t3tools/contracts";
import { parseT3ProjectFile } from "@t3tools/shared/t3ProjectFile";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";

import {
  getProjectFileQueryAtom,
  resolveProjectFileQueryData,
} from "~/components/files/projectFilesQueryState";
import { appAtomRegistry } from "~/rpc/atomRegistry";

type T3ProjectFileRequest = ReturnType<typeof repositoryFileRequest>;

function projectFileQuery(environmentId: EnvironmentId, file: T3ProjectFileRequest) {
  return getProjectFileQueryAtom(environmentId, file.cwd, file.path, file.repositoryTarget);
}

function toT3ProjectFile(
  environmentId: EnvironmentId,
  file: T3ProjectFileRequest,
  result: ProjectReadFileResult | null,
): T3ProjectFile | null {
  const data = resolveProjectFileQueryData(environmentId, file.cwd, file.path, result);
  if (data === null || data.exists === false || data.truncated) return null;
  return parseT3ProjectFile(data.contents);
}

// Matches the destination read bound used when a draft changes project or machine.
const REFRESH_WAIT_MS = 5_000;

export async function readT3ProjectFile(
  environmentId: EnvironmentId,
  workspaceRoot: string,
  signal?: AbortSignal,
  repositoryScope?: RepositoryFileScope,
): Promise<T3ProjectFile | null> {
  const file = repositoryFileRequest(workspaceRoot, T3_PROJECT_FILE_NAME, repositoryScope);
  const query = projectFileQuery(environmentId, file);
  // A refresh that fails, or stalls on a reconnecting host, keeps the last file read.
  const lastRead = Option.getOrNull(AsyncResult.value(appAtomRegistry.get(query)));
  const refreshWait = AbortSignal.timeout(REFRESH_WAIT_MS);
  const result = await executeAtomQuery(appAtomRegistry, query, {
    reportDefect: false,
    reportFailure: false,
    signal:
      lastRead === null ? signal : AbortSignal.any(signal ? [signal, refreshWait] : [refreshWait]),
  });
  return toT3ProjectFile(environmentId, file, result._tag === "Success" ? result.value : lastRead);
}

/** The project's settled t3.json, or `undefined` while none has loaded or a refresh is in flight. */
export function peekT3ProjectFile(
  environmentId: EnvironmentId,
  workspaceRoot: string,
  repositoryScope?: RepositoryFileScope,
): T3ProjectFile | null | undefined {
  const file = repositoryFileRequest(workspaceRoot, T3_PROJECT_FILE_NAME, repositoryScope);
  const result = appAtomRegistry.get(projectFileQuery(environmentId, file));
  return AsyncResult.isSuccess(result) && !result.waiting
    ? toT3ProjectFile(environmentId, file, result.value)
    : undefined;
}

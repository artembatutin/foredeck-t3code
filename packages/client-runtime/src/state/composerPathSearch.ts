import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { RepositoryTarget } from "@t3tools/contracts/fd/multirepo";

export interface ComposerPathSearchEntry {
  readonly path: string;
  readonly kind: "file" | "directory";
  readonly parentPath?: string;
}

export interface ComposerPathSearchTarget {
  readonly environmentId: EnvironmentId | null;
  readonly cwd: string | null;
  readonly repositoryTarget?: RepositoryTarget | undefined;
  readonly query: string | null;
}

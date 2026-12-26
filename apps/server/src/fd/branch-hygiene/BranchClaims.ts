import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/** A branch some owner of branches, such as Factory, made for a piece of work. */
export interface BranchClaim {
  readonly id: string;
  /** What the branch was made for, as a person reads it. */
  readonly label: string;
  /** The same for every claim of one piece of work, so an ended one is known to be superseded. */
  readonly workKey: string;
  readonly branch: string;
  readonly worktreePath: string | null;
  readonly status: "active" | "done" | "cancelled";
  /** When it ended; null while active. */
  readonly endedAt: string | null;
}

/** The claims could not be read, so nothing can be judged free. */
export class BranchClaimsError extends Schema.TaggedError<BranchClaimsError>()(
  "BranchClaimsError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Could not read which deliveries use this project's branches.";
  }
}

/**
 * Who made a project's branches. A port, so this feature imports nothing of Factory, which
 * removes its own branches through it.
 */
export class BranchClaims extends Context.Service<
  BranchClaims,
  {
    readonly read: (projectId: ProjectId) => Effect.Effect<
      {
        readonly claims: ReadonlyArray<BranchClaim>;
        /** Days after which an ended claim's unmerged branch is proposed for deletion; null never. */
        readonly proposeAfterDays: number | null;
      },
      BranchClaimsError
    >;
  }
>()("t3/fd/branch-hygiene/BranchClaims") {}

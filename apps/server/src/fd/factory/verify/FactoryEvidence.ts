import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { FactoryDeliveryId, FactoryTaskId } from "@t3tools/contracts/fd/factory";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../../../config.ts";

/** Creating, listing, reading or writing a delivery's evidence failed; the failure stays in `cause`. */
export class FactoryEvidenceError extends Schema.TaggedError<FactoryEvidenceError>()(
  "FactoryEvidenceError",
  {
    operation: Schema.Literals(["create", "list", "read", "write"]),
    path: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Factory could not ${this.operation} evidence at ${this.path}.`;
  }
}

/** One numbered run's evidence files, `<prefix>-<number>.<extension>`. */
export interface FactoryEvidenceRun {
  readonly number: number;
  readonly file: (extension: "log" | "json") => string;
}

/**
 * A delivery's evidence folder, `<stateDir>/fd-factory/<deliveryId>/` under T3 home. Evidence
 * never goes in the repository: an agent could edit it, and it would dirty the tree.
 */
export class FactoryEvidence extends Context.Service<
  FactoryEvidence,
  {
    /**
     * The next run number for `prefix` in the delivery's folder (created on demand): one more
     * than the highest number any file of that prefix already uses.
     */
    readonly nextRun: (
      deliveryId: FactoryDeliveryId,
      prefix: "setup" | "verify" | "review",
    ) => Effect.Effect<FactoryEvidenceRun, FactoryEvidenceError>;
    /**
     * The task's `approval-<taskId>.json` path in the delivery's folder, created on demand, or
     * for no task (a parent's approval of its whole branch) `approval.json`.
     */
    readonly approvalFile: (
      deliveryId: FactoryDeliveryId,
      taskId: FactoryTaskId | null,
    ) => Effect.Effect<string, FactoryEvidenceError>;
    /**
     * The next `main-check-<n>` run in the project's main check folder,
     * `<stateDir>/fd-factory/main-check/<projectId>/`, created on demand.
     */
    readonly nextMainCheck: (
      projectId: ProjectId,
    ) => Effect.Effect<FactoryEvidenceRun, FactoryEvidenceError>;
    /** The delivery's `plan.json` path in its folder, created on demand. */
    readonly planFile: (
      deliveryId: FactoryDeliveryId,
    ) => Effect.Effect<string, FactoryEvidenceError>;
    /** The delivery's `criteria.json` path, its criteria as classed at start, created on demand. */
    readonly criteriaFile: (
      deliveryId: FactoryDeliveryId,
    ) => Effect.Effect<string, FactoryEvidenceError>;
  }
>()("t3/fd/factory/verify/FactoryEvidence") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = path.join(config.stateDir, "fd-factory");

  const directoryOf = (deliveryId: FactoryDeliveryId) => ensure(path.join(root, deliveryId));

  const ensure = (directory: string) =>
    fileSystem.makeDirectory(directory, { recursive: true }).pipe(
      Effect.as(directory),
      Effect.catchTags({
        PlatformError: (cause) =>
          Effect.fail(new FactoryEvidenceError({ operation: "create", path: directory, cause })),
      }),
    );

  const nextIn = Effect.fn("FactoryEvidence.nextIn")(function* (directory: string, prefix: string) {
    const names = yield* fileSystem.readDirectory(directory).pipe(
      Effect.catchTags({
        PlatformError: (cause) =>
          Effect.fail(new FactoryEvidenceError({ operation: "list", path: directory, cause })),
      }),
    );
    const pattern = new RegExp(`^${prefix}-(\\d+)\\.`);
    const number = Math.max(0, ...names.map((name) => Number(pattern.exec(name)?.[1] ?? 0))) + 1;
    return {
      number,
      file: (extension: "log" | "json") => path.join(directory, `${prefix}-${number}.${extension}`),
    };
  });

  return FactoryEvidence.of({
    nextRun: Effect.fn("FactoryEvidence.nextRun")(function* (deliveryId, prefix) {
      return yield* nextIn(yield* directoryOf(deliveryId), prefix);
    }),
    nextMainCheck: Effect.fn("FactoryEvidence.nextMainCheck")(function* (projectId) {
      return yield* nextIn(yield* ensure(path.join(root, "main-check", projectId)), "main-check");
    }),
    approvalFile: Effect.fn("FactoryEvidence.approvalFile")(function* (deliveryId, taskId) {
      const name = taskId === null ? "approval.json" : `approval-${taskId}.json`;
      return path.join(yield* directoryOf(deliveryId), name);
    }),
    planFile: Effect.fn("FactoryEvidence.planFile")(function* (deliveryId) {
      return path.join(yield* directoryOf(deliveryId), "plan.json");
    }),
    criteriaFile: Effect.fn("FactoryEvidence.criteriaFile")(function* (deliveryId) {
      return path.join(yield* directoryOf(deliveryId), "criteria.json");
    }),
  });
});

export const layer = Layer.effect(FactoryEvidence, make);

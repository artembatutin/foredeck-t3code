import { ProjectId } from "@t3tools/contracts";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { FactoryService, FactorySettings, FactoryThreadEffects } from "../factory/index.ts";
import * as FactoryBackend from "./FactoryBackend.ts";

const projectId = ProjectId.make("project-alpha");
const modelMissing = new FactoryThreadEffects.FactoryModelMissingError({
  projectId,
  role: "author",
});

const layer = Layer.mergeAll(
  Layer.mock(FactoryService.FactoryService)({
    start: () => Effect.fail(modelMissing),
    previewReviewedExecution: () => Effect.fail(modelMissing),
  }),
  Layer.mock(FactorySettings.FactorySettings)({}),
);

// A refusal retires the assignment with its reason; anything else is retried as an unknown outcome.
it.effect("refuses a start and a review of a project with no model, naming the model", () =>
  Effect.gen(function* () {
    const factory = yield* FactoryBackend.make;
    const review = yield* FactoryBackend.makeReview;

    const start = yield* Effect.flip(
      factory.start({
        deliveryId: "delivery-1",
        item: {
          sourceId: WorkSourceId.make("7e2aa85e-9347-44ce-b019-cb8dfd365b20"),
          itemId: WorkItemId.make("fd-aaaaaa"),
        },
        kind: "single",
        runtimeModeCeiling: "approval-required",
      }),
    );
    const preview = yield* Effect.flip(
      review.preview({ projectId, runtimeCeiling: "approval-required" }),
    );

    for (const refused of [start, preview]) {
      assert.strictEqual(refused._tag, "HandoffFactoryRefused");
      assert.include(refused.message, "model");
    }
  }).pipe(Effect.provide(layer)),
);

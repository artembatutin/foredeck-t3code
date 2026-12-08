import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import {
  type FactoryDelivery,
  FactoryDeliveryId,
  FactoryError,
  FactoryPlan,
} from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  clearSetupRefusal,
  FACTORY_NOT_CONFIGURED_TEXT,
  type FactoryDeliverInput,
  factoryDeliverable,
  factoryErrorText,
  factoryStartFailure,
  factoryParentDeliverable,
  factoryStartRequest,
  recordSetupRefusal,
  recordStarted,
  setupRefusalOf,
} from "./deliver.ts";
import { factoryPlanGate } from "./planGate.ts";

const envA = EnvironmentId.make("env-a");
const envB = EnvironmentId.make("env-b");
const projectId = ProjectId.make("p1");
const sourceId = WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4");
const itemRef = { sourceId, itemId: WorkItemId.make("fd-7k3qa2") };
const otherRef = { sourceId, itemId: WorkItemId.make("fd-9x1zz0") };

const delivery = (id: string, overrides: Partial<FactoryDelivery> = {}): FactoryDelivery => ({
  deliveryId: FactoryDeliveryId.make(id),
  projectId,
  itemRef,
  childIds: [],
  status: "running",
  rounds: { fix: 0, review: 0 },
  threads: {},
  receipts: [],
  reviews: [],
  stageRuns: [],
  createdAt: "2026-10-21T09:00:00.000Z",
  updatedAt: "2026-10-21T09:00:00.000Z",
  ...overrides,
});

const decodeFactoryError = Schema.decodeUnknownSync(FactoryError);
const decodePlan = Schema.decodeUnknownSync(FactoryPlan);

const input = (overrides: Partial<FactoryDeliverInput> = {}): FactoryDeliverInput => ({
  environmentId: envA,
  itemRef,
  supported: true,
  connected: true,
  startPermitted: true,
  deliveries: [],
  started: [],
  ...overrides,
});

describe("factoryDeliverable", () => {
  const cases: ReadonlyArray<readonly [string, Partial<FactoryDeliverInput>, boolean]> = [
    ["an item without deliveries", {}, true],
    ["a server without Factory", { supported: false }, false],
    ["a disconnected destination", { connected: false }, false],
    ["a session without the start grant", { startPermitted: false }, false],
    ["deliveries not loaded yet", { deliveries: null }, false],
    ["an open delivery", { deliveries: [delivery("d1", { status: "blocked" })] }, false],
    [
      "a delivery with an unknown status",
      { deliveries: [delivery("d1", { status: "unknown" })] },
      false,
    ],
    [
      "a terminal-only history",
      {
        deliveries: [
          delivery("d1", { status: "done" }),
          delivery("d2", { status: "cancelled", createdAt: "2026-10-22T09:00:00.000Z" }),
        ],
      },
      true,
    ],
    [
      "an open delivery behind a newer terminal one",
      {
        deliveries: [
          delivery("d1", { status: "stopped" }),
          delivery("d2", { status: "cancelled", createdAt: "2026-10-22T09:00:00.000Z" }),
        ],
      },
      false,
    ],
    [
      "a just-started delivery the list does not hold yet",
      {
        deliveries: [delivery("d1", { status: "done" })],
        started: [{ environmentId: envA, delivery: delivery("d2", { status: "queued" }) }],
      },
      false,
    ],
    [
      "a just-started delivery the list now holds as cancelled",
      {
        deliveries: [delivery("d2", { status: "cancelled" })],
        started: [{ environmentId: envA, delivery: delivery("d2", { status: "queued" }) }],
      },
      true,
    ],
    [
      "a just-started delivery of the same item on another environment",
      { started: [{ environmentId: envB, delivery: delivery("d2", { status: "queued" }) }] },
      true,
    ],
    [
      "another item's open delivery",
      {
        deliveries: [delivery("d1", { itemRef: otherRef })],
        started: [{ environmentId: envA, delivery: delivery("d2", { itemRef: otherRef }) }],
      },
      true,
    ],
  ];

  it.each(cases)("with %s", (_name, overrides, offered) => {
    expect(factoryDeliverable(input(overrides))).toBe(offered);
  });
});

describe("Deliver as parent", () => {
  const planned = (overrides: Partial<FactoryDeliverInput> = {}) =>
    input({ planning: true, ...overrides });

  it("is not offered for a Markdown item on a server that plans, where Deliver is", () => {
    expect(factoryDeliverable(planned())).toBe(true);
    expect(factoryParentDeliverable(planned(), "markdown")).toBe(false);
    expect(
      factoryParentDeliverable(
        planned({ deliveries: [delivery("d1", { status: "done" })] }),
        "markdown",
      ),
    ).toBe(false);
  });

  it("is not offered for an item of any other source either", () => {
    for (const kind of ["jira", "github", "sentry", undefined] as const) {
      expect(factoryParentDeliverable(planned(), kind)).toBe(false);
      expect(factoryDeliverable(planned())).toBe(true);
    }
  });

  it("leaves a parent stored before at its plan gate, shown on a server that plans", () => {
    const plan = decodePlan({
      tasks: [
        {
          id: "export-csv",
          title: "Export CSV",
          kind: "feature",
          summary: "Build the export.",
          acceptance: ["The export works."],
          testPlan: [{ criterion: 1, check: "The export is tested.", paths: ["src/x.test.ts"] }],
          likelyPaths: ["src/x.ts"],
          risk: "normal",
        },
      ],
      note: "One task.",
    });
    const parent = delivery("d1", {
      status: "waiting",
      stage: { name: "approve_plan", kind: "gate" },
      plan,
    });
    const all = { update: true, approve: true, reject: true, replan: true };

    expect(factoryParentDeliverable(planned({ deliveries: [parent] }), "markdown")).toBe(false);
    expect(
      factoryPlanGate({
        environmentId: envA,
        itemRef,
        planning: true,
        connected: true,
        deliveries: [parent],
        permitted: all,
      }),
    ).toEqual({
      destination: { environmentId: envA, deliveryId: parent.deliveryId },
      plan,
      offered: all,
    });
  });

  it("starts the item as a parent, and a single start names no kind", () => {
    const target = { environmentId: envA, projectId, itemRef };
    expect(factoryStartRequest(target, "parent")).toEqual({
      environmentId: envA,
      input: { itemRef, kind: "parent" },
    });
    expect(factoryStartRequest(target)).toEqual({ environmentId: envA, input: { itemRef } });
    expect(factoryStartRequest(target, "single")).toEqual({
      environmentId: envA,
      input: { itemRef },
    });
  });
});

describe("recordStarted", () => {
  it("keeps one start per item and environment, the latest", () => {
    const first = delivery("d1", { status: "queued" });
    const second = delivery("d2", { status: "queued" });
    const onB = delivery("d3", { status: "queued" });
    const started = recordStarted(
      recordStarted(recordStarted([], envA, first), envB, onB),
      envA,
      second,
    );
    expect(started).toEqual([
      { environmentId: envB, delivery: onB },
      { environmentId: envA, delivery: second },
    ]);
  });
});

describe("factoryStartRequest", () => {
  it("starts the target's item on the target's environment", () => {
    expect(factoryStartRequest({ environmentId: envB, projectId, itemRef })).toEqual({
      environmentId: envB,
      input: { itemRef },
    });
  });
});

describe("factoryErrorText", () => {
  const failure = (reason: FactoryError["reason"], message: string) =>
    Cause.fail(new FactoryError({ reason, message }));

  it("names Project settings → Factory when the project has no verify command", () => {
    const text = factoryErrorText(
      failure(
        "not_configured",
        "Set a verify command in the project's Factory settings before starting a delivery.",
      ),
    );
    expect(text).toBe(FACTORY_NOT_CONFIGURED_TEXT);
    expect(text).toContain("Project settings → Factory");
  });

  it("asks for setup in place only for a missing verify command or model", () => {
    const needsSetup = (cause: Cause.Cause<unknown>) => factoryStartFailure(cause).needsSetup;
    expect(needsSetup(failure("not_configured", "No verify command."))).toBe(true);
    expect(needsSetup(failure("model_missing", "Choose a model for the author."))).toBe(true);
    expect(needsSetup(failure("conflict", "Already delivering."))).toBe(false);
    expect(
      needsSetup(
        Cause.fail(decodeFactoryError({ _tag: "FactoryError", reason: "newer", message: "" })),
      ),
    ).toBe(false);
    expect(needsSetup(Cause.fail({ reason: "model_missing" }))).toBe(false);
    expect(
      factoryStartFailure(failure("model_missing", "Choose a model for the author.")).message,
    ).toBe("Choose a model for the author.");

    // The refusal is kept for its target until that target's next start returns, or this client
    // saves the project's settings; another item's start leaves it.
    const target = { environmentId: envA, projectId, itemRef };
    const other = { ...target, itemRef: otherRef };
    const setup = { message: "Choose a model for the author.", needsSetup: true };
    const kept = recordSetupRefusal(null, target, setup);
    expect(setupRefusalOf(kept, target)).toBe("Choose a model for the author.");
    expect(setupRefusalOf(kept, other)).toBeNull();
    expect(recordSetupRefusal(kept, target, { message: "Busy.", needsSetup: false })).toBeNull();
    expect(recordSetupRefusal(kept, other, { message: "Busy.", needsSetup: false })).toBe(kept);
    expect(recordSetupRefusal(kept, other, null)).toBe(kept);
    expect(recordSetupRefusal(kept, target, null)).toBeNull();
    expect(clearSetupRefusal(kept, envA, projectId)).toBeNull();
    expect(clearSetupRefusal(kept, envB, projectId)).toBe(kept);
  });

  it("shows a Factory error's own fixed message for other reasons", () => {
    const conflict = "This Work item already has a Factory delivery that is not done or cancelled.";
    expect(factoryErrorText(failure("conflict", conflict))).toBe(conflict);
    const refused = "Only a running delivery can stop after its step; this one is blocked.";
    expect(factoryErrorText(failure("refused", refused))).toBe(refused);
  });

  it("shows the refusal to start a parent as the server wrote it", () => {
    const retired = decodeFactoryError({
      _tag: "FactoryError",
      reason: "unsupported_source",
      message:
        "Factory no longer starts a parent delivery. Split the item with Break down in Work, then deliver the items you create.",
    });
    expect(factoryErrorText(Cause.fail(retired))).toBe(retired.message);
  });

  it("shows the message of a reason this build does not know", () => {
    const error = decodeFactoryError({
      _tag: "FactoryError",
      reason: "quota_exceeded",
      message: "Factory has too many deliveries running.",
    });
    expect(error.reason).toBe("unavailable");
    expect(factoryErrorText(Cause.fail(error))).toBe("Factory has too many deliveries running.");
  });

  it("falls back to fixed text when a failure carries no message", () => {
    const fallback = "Factory could not complete the request. Try again.";
    expect(factoryErrorText(failure("unavailable", "  "))).toBe(fallback);
    expect(factoryErrorText(Cause.die("boom"))).toBe(fallback);
    expect(factoryErrorText(Cause.fail({ reason: "refused" }))).toBe(fallback);
    expect(factoryErrorText(Cause.die(new Error("The connection closed.")))).toBe(
      "The connection closed.",
    );
    expect(factoryErrorText(Cause.fail(new Error("The connection closed.")))).toBe(
      "The connection closed.",
    );
  });
});

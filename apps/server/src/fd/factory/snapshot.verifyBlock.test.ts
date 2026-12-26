import { describe, expect, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  FactoryDelivery,
  FactoryDeliveryId,
  type FactoryVerifyReceipt,
} from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import * as Schema from "effect/Schema";

import type { FactoryDeliveryWithRuns } from "./FactoryService.ts";
import {
  type FactoryBlock,
  type FactoryDeliveryState,
  queuedDeliveryState,
} from "./pipeline/state.ts";
import { toFactoryDelivery } from "./snapshot.ts";

const author = ThreadId.make("thread-author");
const nope = { executable: "npm", args: ["run", "nope"] };
const fixed = { executable: "npm", args: ["test"] };
const savedAt = "2026-12-06T10:30:00.000Z";

const receipt = (number: number, headSha: string): FactoryVerifyReceipt => ({
  version: 1,
  headSha,
  tree: "b".repeat(40),
  startedAt: "2026-12-06T10:00:00.000Z",
  finishedAt: "2026-12-06T10:01:00.000Z",
  code: 1,
  timedOut: false,
  durationMs: 60_000,
  command: nope,
  settingsHash: "settings-hash",
  platform: "darwin-arm64",
  logPath: `/evidence/verify-${number}.log`,
  outputHash: `output-${number}`,
});

const sameHeads = [receipt(1, "c".repeat(40)), receipt(2, "c".repeat(40))];
const differentHeads = [receipt(1, "c".repeat(40)), receipt(2, "d".repeat(40))];

const blockedAt = (
  block: FactoryBlock,
  receipts: ReadonlyArray<FactoryVerifyReceipt>,
): FactoryDeliveryState => ({
  ...queuedDeliveryState({ branch: "work/fd-t199e2", baseRef: "HEAD" }),
  status: "blocked",
  stage: "verify",
  worktreePath: "/worktrees/fd-t199e2",
  threads: { author },
  rounds: { fix: 1, review: 0 },
  receipts,
  block,
});

const repeated: FactoryBlock = { reason: "repeated_failure", stage: "verify" };

const delivery = (
  state: FactoryDeliveryState,
  verifyCommand: FactoryVerifyReceipt["command"] | null | undefined,
): FactoryDeliveryWithRuns => ({
  deliveryId: FactoryDeliveryId.make("481ca82e"),
  projectId: ProjectId.make("sample-todo"),
  itemRef: {
    sourceId: WorkSourceId.make("7e2aa85e-9347-44ce-b019-cb8dfd365b20"),
    itemId: WorkItemId.make("fd-t199e2"),
  },
  parentId: null,
  state,
  stageRuns: [],
  stageAttempts: {},
  ...(verifyCommand === undefined ? {} : { savedVerify: { verifyCommand, savedAt } }),
  createdAt: "2026-12-06T09:00:00.000Z",
  updatedAt: "2026-12-06T10:01:00.000Z",
});

const encodeDelivery = Schema.encodeSync(FactoryDelivery);
const decodeDelivery = Schema.decodeUnknownSync(FactoryDelivery);
const roundTrip = (snapshot: FactoryDelivery) => decodeDelivery(encodeDelivery(snapshot));

describe("a delivery blocked at verify", () => {
  it("says the repair changed no code, and that the command did not change, on the same head and command", () => {
    const snapshot = toFactoryDelivery(delivery(blockedAt(repeated, sameHeads), nope));
    expect(snapshot.needsYou).toBe(
      "Verify failed the same way after a repair that changed no code.",
    );
    expect(snapshot.verifyBlock).toEqual({ sameHead: true, commandChanged: false, savedAt });
    expect(roundTrip(snapshot)).toStrictEqual(snapshot);
  });

  it("says the command changed since its last receipt ran, on the same head", () => {
    const snapshot = toFactoryDelivery(delivery(blockedAt(repeated, sameHeads), fixed));
    expect(snapshot.needsYou).toBe(
      "Verify failed the same way after a repair that changed no code.",
    );
    expect(snapshot.verifyBlock).toEqual({ sameHead: true, commandChanged: true, savedAt });
  });

  it("keeps today's sentence when the repair moved the head", () => {
    const snapshot = toFactoryDelivery(delivery(blockedAt(repeated, differentHeads), nope));
    expect(snapshot.needsYou).toBe(
      "Verify failed the same way after a repair, so Factory stopped repairing.",
    );
    expect(snapshot.verifyBlock).toEqual({ sameHead: false, commandChanged: false, savedAt });
  });

  it("carries the facts for a verify that failed with no fix round left, too", () => {
    const snapshot = toFactoryDelivery(
      delivery(blockedAt({ reason: "verify_failed" }, sameHeads), null),
    );
    expect(snapshot.needsYou).toBe("Verify failed with no fix round left.");
    expect(snapshot.verifyBlock).toEqual({ sameHead: true, commandChanged: true, savedAt });
  });

  it("carries no facts without the settings, or for a block at another stage", () => {
    expect(
      toFactoryDelivery(delivery(blockedAt(repeated, sameHeads), undefined)),
    ).not.toHaveProperty("verifyBlock");
    expect(
      toFactoryDelivery(
        delivery(blockedAt({ reason: "repeated_failure", stage: "review" }, sameHeads), nope),
      ),
    ).not.toHaveProperty("verifyBlock");
  });

  it("never carries a command", () => {
    const snapshot = toFactoryDelivery(delivery(blockedAt(repeated, sameHeads), fixed));
    expect(JSON.stringify(snapshot)).not.toContain("nope");
  });
});

import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { WorkError } from "@t3tools/contracts/fd/work-management";
import * as Cause from "effect/Cause";
import { describe, expect, it } from "vite-plus/test";

import {
  workStartChoices,
  workStartEntry,
  workStartModelMissing,
  workStartNeedsModel,
  workStartOpensOn,
  workStartThreadMode,
} from "./startEntry.ts";

const open = ThreadId.make("thread-1");

describe("workStartEntry", () => {
  it.each([
    [
      { canStart: true, openThreadId: null },
      { start: true, continueThreadId: null, primary: "start" },
    ],
    // An open thread leads with Continue and keeps Start within reach.
    [
      { canStart: true, openThreadId: open },
      { start: true, continueThreadId: open, primary: "continue" },
    ],
    [
      { canStart: false, openThreadId: open },
      { start: false, continueThreadId: open, primary: "continue" },
    ],
    [
      { canStart: false, openThreadId: null },
      { start: false, continueThreadId: null, primary: null },
    ],
  ])("%j", (input, expected) => {
    expect(workStartEntry(input)).toEqual(expected);
  });
});

describe("workStartEntry with finished or closed work", () => {
  it.each([null, open])("leads with Mark done where the top line offers it (thread %s)", (id) => {
    expect(workStartEntry({ canStart: true, openThreadId: id, markDone: true }).primary).toBe(
      "mark-done",
    );
    expect(
      workStartEntry({ canStart: false, openThreadId: id, markDone: true, closed: true }).primary,
    ).toBe("mark-done");
  });

  it.each([null, open])("leads with nothing on a closed item (thread %s)", (id) => {
    expect(workStartEntry({ canStart: true, openThreadId: id, closed: true })).toEqual({
      start: true,
      continueThreadId: id,
      primary: null,
    });
  });
});

describe("workStartEntry with an item another feature holds", () => {
  const held = { held: true, offersStart: false };

  it.each([
    { canStart: true, openThreadId: null },
    { canStart: true, openThreadId: open },
    { canStart: false, openThreadId: open },
    { canStart: true, openThreadId: open, markDone: true },
  ])("offers no action and leads with nothing: %j", (input) => {
    expect(workStartEntry({ ...input, hold: held })).toEqual({
      start: false,
      continueThreadId: null,
      primary: null,
    });
  });

  it("decides as without a hold once the hold ends", () => {
    const free = { held: false, offersStart: false };
    expect(workStartEntry({ canStart: true, openThreadId: open, hold: free })).toEqual({
      start: true,
      continueThreadId: open,
      primary: "continue",
    });
    expect(workStartEntry({ canStart: true, openThreadId: null, hold: free })).toEqual({
      start: true,
      continueThreadId: null,
      primary: "start",
    });
    expect(workStartEntry({ canStart: true, openThreadId: null, hold: null }).primary).toBe(
      "start",
    );
  });

  it("keeps Start offered but not leading where the feature's card offers its own start", () => {
    const offers = { held: false, offersStart: true };
    expect(workStartEntry({ canStart: true, openThreadId: null, hold: offers })).toEqual({
      start: true,
      continueThreadId: null,
      primary: null,
    });
    expect(workStartEntry({ canStart: true, openThreadId: open, hold: offers }).primary).toBe(
      "continue",
    );
  });
});

describe("workStartModelMissing", () => {
  it("reads only Work's model refusal as one", () => {
    const refusal = (reason: string) =>
      Cause.fail(new WorkError({ reason: reason as WorkError["reason"], message: "refused" }));
    expect(workStartModelMissing(refusal("model_missing"))).toBe(true);
    expect(workStartModelMissing(refusal("invalid_request"))).toBe(false);
    expect(workStartModelMissing(Cause.fail(new Error("model_missing")))).toBe(false);
  });
});

describe("workStartNeedsModel", () => {
  const chosen = { instanceId: ProviderInstanceId.make("instance"), model: "model" };

  it.each([
    {
      name: "settings not read yet",
      model: undefined,
      read: false,
      refused: false,
      expected: false,
    },
    { name: "a project default", model: chosen, read: true, refused: false, expected: false },
    { name: "no project default", model: null, read: true, refused: false, expected: true },
    { name: "a default left out", model: undefined, read: true, refused: false, expected: true },
    { name: "a server refusal", model: chosen, read: true, refused: true, expected: true },
  ] as const)(
    "asks for a model only where nothing names one: $name",
    ({ model, read, refused, expected }) => {
      expect(workStartNeedsModel(model, read, refused)).toBe(expected);
    },
  );
});

describe("the choice Start opens on", () => {
  const all = workStartChoices({ breakdown: true, deliver: true });
  const epic = { nativeType: { id: "10000", name: "Epic" }, children: [] };
  const story = { nativeType: { id: "10001", name: "Story" }, children: [] };

  it("offers Break down, Deliver and Thread in that order, each only where it exists", () => {
    expect(all).toEqual(["breakdown", "deliver", "thread"]);
    expect(workStartChoices({ breakdown: false, deliver: true })).toEqual(["deliver", "thread"]);
    expect(workStartChoices({ breakdown: true, deliver: false })).toEqual(["breakdown", "thread"]);
    expect(workStartChoices({ breakdown: false, deliver: false })).toEqual(["thread"]);
  });

  it("opens an epic, named in any case, on Break down", () => {
    expect(workStartOpensOn(all, epic)).toBe("breakdown");
    expect(workStartOpensOn(all, { nativeType: { name: "EPIC" } })).toBe("breakdown");
  });

  it("opens an item with children on Break down", () => {
    expect(workStartOpensOn(all, { ...story, children: [{ id: "child" }] })).toBe("breakdown");
    expect(workStartOpensOn(all, { children: [{ id: "child" }] })).toBe("breakdown");
  });

  it("opens a deliverable story on Deliver", () => {
    expect(workStartOpensOn(all, story)).toBe("deliver");
    expect(workStartOpensOn(all, {})).toBe("deliver");
  });

  it("opens an item that cannot be delivered on Thread", () => {
    const choices = workStartChoices({ breakdown: true, deliver: false });
    expect(workStartOpensOn(choices, story)).toBe("thread");
  });

  it("never opens on Break down where the server lacks it", () => {
    expect(workStartOpensOn(workStartChoices({ breakdown: false, deliver: true }), epic)).toBe(
      "deliver",
    );
    expect(workStartOpensOn(workStartChoices({ breakdown: false, deliver: false }), epic)).toBe(
      "thread",
    );
  });

  it("starts a Plan thread with Plan first, an Implement thread without, and Break down's own", () => {
    expect(workStartThreadMode("thread", true)).toBe("plan");
    expect(workStartThreadMode("thread", false)).toBe("implement");
    expect(workStartThreadMode("breakdown", false)).toBe("breakdown");
    expect(workStartThreadMode("breakdown", true)).toBe("breakdown");
  });
});

import { expect, it } from "vite-plus/test";

import { pullRequestWatchActor } from "./watchActor.ts";

type TurnItems = Parameters<typeof pullRequestWatchActor>[0]["turnItems"];

const message = (runId: string, messageId: string) => ({ type: "user_message", runId, messageId });
const actor = (working: boolean, items: ReadonlyArray<object>, stage?: string) =>
  pullRequestWatchActor({
    working,
    turnItems: items as TurnItems,
    factory: stage === undefined ? null : { word: stage },
  });

it("names the agent while a run is live and Factory between runs", () => {
  const conflict = message("run-2", "factory-merge-conflict-message:delivery:8");
  const steer = message("run-2", "message:steer");
  expect(actor(true, [conflict, steer], "Merge")).toEqual({ type: "agent", fixingConflict: true });
  expect(actor(true, [conflict, message("run-3", "message:owner")])).toEqual({
    type: "agent",
    fixingConflict: false,
  });
  expect(actor(false, [conflict], "Verify")).toEqual({ type: "factory", stage: "Verify" });
  expect(actor(false, [conflict])).toBeNull();
});

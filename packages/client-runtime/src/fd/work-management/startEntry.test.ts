import { ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { workStartEntry } from "./startEntry.ts";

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

import { expect, it } from "@effect/vitest";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";

import { OrchestratorToolkit } from "./tools.ts";

it("refuses a t3_thread_update whose fields do not fit its action", () => {
  const decode = Schema.decodeUnknownExit(
    OrchestratorToolkit.tools.t3_thread_update.parametersSchema,
  );
  expect(Exit.isFailure(decode({ action: "rename" }))).toBe(true);
  expect(Exit.isFailure(decode({ action: "regenerate_title", title: "New" }))).toBe(true);
  expect(Exit.isSuccess(decode({ action: "rename", title: "New", environmentId: undefined }))).toBe(
    true,
  );
});

// timeOfDay and runAt are decoding transforms, so their own descriptions never reach the
// advertised schema; the schedule's description is where an agent learns both formats.
it("states the timeOfDay and runAt formats in the schedule_task schema", () => {
  const schema = JSON.stringify(Tool.getJsonSchema(OrchestratorToolkit.tools.schedule_task));
  expect(schema).toContain("HH:MM");
  expect(schema).toContain("offset");
});

// An update that leaves `signature` out turns signing off, unlike `filters`, which keeps its stored value.
it("states in the schedule_task schema that an update without signature removes the stored check", () => {
  const schema = JSON.stringify(Tool.getJsonSchema(OrchestratorToolkit.tools.schedule_task));
  expect(schema).toContain("removes the stored check and secret");
});

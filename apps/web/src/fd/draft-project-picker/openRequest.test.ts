import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";

import { startNewThreadChoosingProject, useDraftProjectPickerRequest } from "./openRequest";

const environmentId = EnvironmentId.make("environment-1");
const projectRef = scopeProjectRef(environmentId, ProjectId.make("project-1"));
const scratchProject = { environmentId, id: ProjectId.make("scratch") };

function run(input: {
  readonly defaultProjectRef: typeof projectRef | null;
  readonly scratch: typeof scratchProject | null;
}) {
  useDraftProjectPickerRequest.getState().setRequested(false);
  const opened: Array<typeof projectRef> = [];
  const handleNewThread = async (ref: typeof projectRef) => {
    opened.push(ref);
  };
  const fallback = vi.fn();
  return startNewThreadChoosingProject({
    context: {
      activeDraftThread: null,
      activeThread: undefined,
      defaultProjectRef: input.defaultProjectRef,
      handleNewThread,
    },
    scratch: {
      scratchEnvironmentId: () => (input.scratch ? environmentId : null),
      openScratchProject: async () => input.scratch,
    },
    fallback,
  }).then(() => ({
    opened,
    fallbacks: fallback.mock.calls.length,
    requested: useDraftProjectPickerRequest.getState().requested,
  }));
}

it.each([
  {
    name: "opens the current project with the picker requested",
    defaultProjectRef: projectRef,
    scratch: scratchProject,
    expected: { opened: [projectRef], fallbacks: 0, requested: true },
  },
  {
    name: "starts without a project when there is no current one",
    defaultProjectRef: null,
    scratch: scratchProject,
    expected: {
      opened: [scopeProjectRef(environmentId, scratchProject.id)],
      fallbacks: 0,
      requested: true,
    },
  },
  {
    name: "falls back and drops the request when no draft can open",
    defaultProjectRef: null,
    scratch: null,
    expected: { opened: [], fallbacks: 1, requested: false },
  },
])("$name", async ({ defaultProjectRef, scratch, expected }) => {
  expect(await run({ defaultProjectRef, scratch })).toEqual(expected);
});

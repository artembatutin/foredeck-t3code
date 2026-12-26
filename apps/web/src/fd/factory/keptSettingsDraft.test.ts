import { factorySettingsDraft } from "@t3tools/client-runtime/fd/factory";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { FactoryProjectSettings } from "@t3tools/contracts/fd/factory";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  clearFactorySettingsDraft,
  keepFactorySettingsDraft,
  takeFactorySettingsDraft,
} from "./keptSettingsDraft";

const SERVER = Schema.decodeSync(FactoryProjectSettings)({});
const unedited = factorySettingsDraft(SERVER);
const edited = { ...unedited, limits: { ...unedited.limits, maxFixRounds: "7" } };
const target = (environmentId: string, projectId: string) => ({
  environmentId: EnvironmentId.make(environmentId),
  projectId: ProjectId.make(projectId),
});

describe("kept Factory settings drafts", () => {
  it("returns a kept draft for its environment and project only", () => {
    const here = target("env-a", "project-a");
    keepFactorySettingsDraft(here, edited);
    expect(takeFactorySettingsDraft(target("env-a", "project-a"))).toBe(edited);
    expect(takeFactorySettingsDraft(target("env-b", "project-a"))).toBeUndefined();
    expect(takeFactorySettingsDraft(target("env-a", "project-b"))).toBeUndefined();
    clearFactorySettingsDraft(here);
  });

  it("clearing removes the kept draft", () => {
    const here = target("env-c", "project-c");
    keepFactorySettingsDraft(here, edited);
    clearFactorySettingsDraft(here);
    expect(takeFactorySettingsDraft(here)).toBeUndefined();
  });

  it("does not keep a draft equal to the server's settings, and drops the one kept", () => {
    const here = target("env-d", "project-d");
    keepFactorySettingsDraft(here, unedited);
    expect(takeFactorySettingsDraft(here)).toBeUndefined();
    keepFactorySettingsDraft(here, edited);
    keepFactorySettingsDraft(here, unedited);
    expect(takeFactorySettingsDraft(here)).toBeUndefined();
  });
});

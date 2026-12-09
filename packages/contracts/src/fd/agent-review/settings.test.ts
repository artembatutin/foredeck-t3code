import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { ProjectId } from "../../baseSchemas.ts";
import {
  keepUnknownOverrideKeys,
  PROJECT_SCOPED_SERVER_SETTING_KEYS,
  ProjectSettingsOverrides,
  ServerSettings,
  ServerSettingsPatch,
} from "../../settings.ts";

const decodeServerSettings = Schema.decodeUnknownSync(ServerSettings);
const encodeServerSettings = Schema.encodeSync(ServerSettings);
const decodeServerSettingsPatch = Schema.decodeUnknownSync(ServerSettingsPatch);
const project = ProjectId.make("project");

const stored = {
  modelSelection: null,
  instructions: "Read-only. Rank findings.",
  checkCommands: "vp run typecheck\nvp run check:changed",
  blockingSeverities: ["blocking", "should-fix"],
};

describe("Agent review project settings", () => {
  it("are project settings that decode to their defaults", () => {
    expect(PROJECT_SCOPED_SERVER_SETTING_KEYS).toContain("agentReview");
    expect(decodeServerSettings({}).agentReview).toEqual({
      modelSelection: null,
      instructions: "",
      checkCommands: "",
      blockingSeverities: ["blocking"],
    });
  });

  it("keep a project's stored values and default only the fields it lacks", () => {
    const settings = decodeServerSettings({
      projectSettingsOverrides: { project: { agentReview: stored } },
    });
    expect(settings.projectSettingsOverrides[project]?.agentReview).toEqual(stored);
    expect(
      decodeServerSettings(encodeServerSettings(settings)).projectSettingsOverrides[project]
        ?.agentReview,
    ).toEqual(stored);
    expect(
      decodeServerSettings({
        projectSettingsOverrides: { project: { agentReview: { instructions: "Read-only." } } },
      }).projectSettingsOverrides[project]?.agentReview,
    ).toEqual({
      modelSelection: null,
      instructions: "Read-only.",
      checkCommands: "",
      blockingSeverities: ["blocking"],
    });
  });

  it("keep what is stored when an older client's write lacks the key", () => {
    const { agentReview: _, ...olderFields } = ProjectSettingsOverrides.fields;
    const olderEntry = keepUnknownOverrideKeys(Schema.Struct(olderFields));
    const olderClientEntry = Schema.encodeSync(olderEntry)(
      Schema.decodeUnknownSync(olderEntry)({ savedPrompts: [], agentReview: stored }),
    );
    const patch = decodeServerSettingsPatch({
      projectSettingsOverrides: { project: olderClientEntry },
    });
    // Decoded as the typed setting, not carried through as an unknown key.
    expect(Object.keys(ProjectSettingsOverrides.fields)).toContain("agentReview");
    expect(patch.projectSettingsOverrides?.[project]?.agentReview).toEqual(stored);
  });

  it("are saved for the environment by a top-level patch", () => {
    expect(decodeServerSettingsPatch({ agentReview: stored }).agentReview).toEqual(stored);
    expect(decodeServerSettingsPatch({ agentReview: {} }).agentReview).toEqual({
      modelSelection: null,
      instructions: "",
      checkCommands: "",
      blockingSeverities: ["blocking"],
    });
    expect(() =>
      decodeServerSettingsPatch({ agentReview: { ...stored, checkCommands: "c".repeat(4_001) } }),
    ).toThrow();
  });

  it("refuse an oversized value in a project patch", () => {
    expect(() =>
      decodeServerSettingsPatch({
        projectSettingsOverrides: {
          project: { agentReview: { ...stored, instructions: "i".repeat(4_001) } },
        },
      }),
    ).toThrow();
  });
});

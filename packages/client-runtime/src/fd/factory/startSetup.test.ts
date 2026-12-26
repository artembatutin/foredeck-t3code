import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  type FactoryCommandDiscovery,
  FactoryProjectSettings,
} from "@t3tools/contracts/fd/factory";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { chooseFactoryRoleModel } from "./settingsDraft.ts";
import {
  factoryStartSetupDraft,
  factoryStartSetupMissing,
  factoryStartSetupSave,
  factoryStartSetupSettings,
  factoryVerifyHelp,
  factoryVerifyPreselection,
} from "./startSetup.ts";

const decode = Schema.decodeUnknownSync(FactoryProjectSettings);
const model = { instanceId: ProviderInstanceId.make("instance-a"), model: "model-a" };
const verify = { executable: "pnpm", args: ["run", "verify"] };

const discoveryOf = (
  proposals: ReadonlyArray<readonly [id: string, source: "script" | "preset"]>,
): FactoryCommandDiscovery => ({
  scripts: "found",
  packageManager: "pnpm",
  lockfiles: ["pnpm-lock.yaml"],
  defaultSetup: null,
  omittedScripts: 0,
  proposals: proposals.map(([id, source]) => ({
    id,
    label: id,
    source,
    purpose: source === "preset" ? "verify" : "any",
    command: { executable: "pnpm", args: ["run", id.slice(id.indexOf(":") + 1)] },
  })),
});

describe("factoryStartSetupMissing", () => {
  it.each([
    { name: "nothing set", settings: {}, projectDefault: null, missing: [true, true] },
    {
      name: "only a project default model",
      settings: {},
      projectDefault: model,
      missing: [true, false],
    },
    {
      name: "only an author model",
      settings: { roles: { author: model } },
      projectDefault: undefined,
      missing: [true, false],
    },
    {
      name: "a planner model does not stand in for the author's",
      settings: { verifyCommand: verify, roles: { planner: model } },
      projectDefault: null,
      missing: [false, true],
    },
    {
      name: "both set",
      settings: { verifyCommand: verify },
      projectDefault: model,
      missing: [false, false],
    },
  ])("names what is missing with $name", ({ settings, projectDefault, missing }) => {
    const [verifyCommand, modelMissing] = missing;
    expect(factoryStartSetupMissing(decode(settings), projectDefault)).toEqual({
      verifyCommand,
      model: modelMissing,
    });
  });

  it("counts a model whose provider the project turns off as missing", () => {
    const off = () => false;
    expect(factoryStartSetupMissing(decode({ roles: { author: model } }), null, off).model).toBe(
      true,
    );
    expect(factoryStartSetupMissing(decode({}), model, off).model).toBe(true);
  });
});

describe("factoryStartSetupMissing with a discovery", () => {
  it("reports no missing verify command when the project has its own check script", () => {
    const discovery = discoveryOf([
      ["script:lint", "script"],
      ["script:check", "script"],
    ]);
    expect(factoryStartSetupMissing(decode({}), model, undefined, discovery)).toEqual({
      verifyCommand: false,
      model: false,
    });
  });

  it("still reports it missing with only another script or a preset", () => {
    const discovery = discoveryOf([
      ["script:lint", "script"],
      ["preset:cargo-test", "preset"],
    ]);
    expect(factoryStartSetupMissing(decode({}), model, undefined, discovery).verifyCommand).toBe(
      true,
    );
  });
});

describe("factoryVerifyHelp", () => {
  it("names the script an empty verify field runs", () => {
    const discovery = discoveryOf([["script:test", "script"]]);
    expect(factoryVerifyHelp(discovery)).toBe(
      "Leave it empty to run pnpm run test, the project's own script.",
    );
  });

  it("says a command is required when discovery found none", () => {
    expect(factoryVerifyHelp(discoveryOf([["script:lint", "script"]]))).toBe(
      "Required before delivering.",
    );
    expect(factoryVerifyHelp(null)).toBe("Required before delivering.");
  });
});

describe("factoryVerifyPreselection", () => {
  it.each([
    {
      ids: ["script:test", "script:check", "script:verify", "script:build"],
      chosen: "script:verify",
    },
    { ids: ["script:build", "script:test", "script:check"], chosen: "script:check" },
    { ids: ["script:lint", "script:test"], chosen: "script:test" },
    { ids: ["script:build", "script:test:unit"], chosen: undefined },
  ])("prefers verify, then check, then test: $chosen", ({ ids, chosen }) => {
    const discovery = discoveryOf(ids.map((id) => [id, "script"] as const));
    expect(factoryVerifyPreselection(discovery)?.id).toBe(chosen);
  });

  it("never chooses a preset or anything without a discovery", () => {
    expect(factoryVerifyPreselection(discoveryOf([["preset:test", "preset"]]))).toBeUndefined();
    expect(factoryVerifyPreselection(null)).toBeUndefined();
  });
});

describe("the in-place save", () => {
  const discovery = discoveryOf([
    ["script:build", "script"],
    ["script:test", "script"],
  ]);

  it("starts the verify field on the preselected script and saves nothing but what was missing", () => {
    const read = decode({});
    const missing = factoryStartSetupMissing(read, null);
    const draft = factoryStartSetupDraft(read, discovery);
    expect(draft.verifyCommand).toEqual({ executable: "pnpm", args: ["run", "test"] });
    // The model step is still empty, so nothing can be saved yet.
    expect(factoryStartSetupSave(missing, draft)).toEqual({ _tag: "Incomplete" });

    const save = factoryStartSetupSave(missing, chooseFactoryRoleModel(draft, "author", model, []));
    expect(save).toEqual({
      _tag: "Save",
      fix: { verifyCommand: { executable: "pnpm", args: ["run", "test"] }, authorModel: model },
    });

    // A model picked before discovery answered keeps the preselection; a cleared field stays clear.
    const early = chooseFactoryRoleModel(factoryStartSetupDraft(read, null), "author", model, []);
    const late = factoryStartSetupDraft(read, discovery, { draft: early, verifyTouched: false });
    expect(factoryStartSetupSave(missing, late)).toEqual(save);
    expect(
      factoryStartSetupDraft(read, discovery, { draft: early, verifyTouched: true }).verifyCommand,
    ).toEqual(early.verifyCommand);
  });

  it("leaves a stored verify command alone and reports a command that cannot be saved", () => {
    const read = decode({ verifyCommand: verify });
    expect(factoryStartSetupDraft(read, discovery).verifyCommand).toEqual(verify);
    const draft = {
      ...factoryStartSetupDraft(decode({}), null),
      verifyCommand: { executable: "", args: ["x"] },
    };
    expect(factoryStartSetupSave({ verifyCommand: true, model: false }, draft)._tag).not.toBe(
      "Save",
    );
  });

  it("writes the fix onto the freshly read settings, keeping what changed elsewhere", () => {
    // Read after another client changed the limits, a role and the setup command.
    const fresh = decode({
      setupCommand: { executable: "pnpm", args: ["install"] },
      roles: { reviewer: model },
      limits: { maxFixRounds: 7, maxReviewRounds: 2, verifyTimeoutMinutes: 45 },
    });
    expect(factoryStartSetupSettings(fresh, { verifyCommand: verify })).toEqual({
      ...fresh,
      verifyCommand: verify,
    });
    expect(factoryStartSetupSettings(fresh, { authorModel: model })).toEqual({
      ...fresh,
      roles: { ...fresh.roles, author: model },
    });
    expect(factoryStartSetupSettings(fresh, {})).toEqual(fresh);
  });
});

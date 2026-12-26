import { factoryCommandFromLine } from "./commandLine.ts";
import {
  chooseFactoryRoleModel,
  factorySettingsDraft,
  factorySettingsFromDraft,
} from "./settingsDraft.ts";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ServerProvider } from "@t3tools/contracts/server";
import { FactoryProjectSettings } from "@t3tools/contracts/fd/factory";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  FACTORY_DEFAULT_ROLE_VALUE,
  type FactorySettingsAccess,
  factoryDiscoveryNote,
  factoryFieldProposals,
  factoryMainCheckOnHold,
  factoryMainCheckPlaceholder,
  factoryMainCheckText,
  factoryOtherModelChoices,
  factoryRoleChoice,
  factoryRoleDescriptors,
  factoryRoleDroppedOptionsText,
  factorySettingsMode,
  factorySettingsSave,
  factorySetupHelp,
  factorySetupPlaceholder,
  type FactorySettingsForm,
  type FactorySettingsTarget,
} from "./settingsSection.ts";

const provider = (
  instanceId: string,
  models: ReadonlyArray<string>,
  overrides: Partial<ServerProvider> = {},
): ServerProvider => ({
  instanceId: ProviderInstanceId.make(instanceId),
  driver: ProviderDriverKind.make(instanceId.startsWith("claude") ? "claudeAgent" : "codex"),
  displayName: instanceId === "codex" ? "Codex" : "Claude",
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-10-21T09:00:00.000Z",
  models: models.map((slug) => ({
    slug,
    name: slug.toUpperCase(),
    isCustom: false,
    capabilities: null,
  })),
  slashCommands: [],
  skills: [],
  ...overrides,
});

const DESTINATION = [provider("codex", ["gpt-5.5", "gpt-5.5-mini"])];

describe("factoryOtherModelChoices", () => {
  it("offers every model the role picker offers but the limited one, and no default", () => {
    const choices = factoryOtherModelChoices(DESTINATION, {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.5",
    });
    expect(choices.map((option) => [option.label, option.selection])).toStrictEqual([
      ["Codex · GPT-5.5-MINI", { instanceId: "codex", model: "gpt-5.5-mini" }],
    ]);
  });
});

describe("factoryRoleChoice", () => {
  it("offers the default and only the destination's own providers and models", () => {
    const choice = factoryRoleChoice(
      [
        ...DESTINATION,
        provider("claudeAgent", ["claude-opus-5-5"], { enabled: false }),
        provider("claude_work", ["claude-sonnet-5-5"], { availability: "unavailable" }),
      ],
      null,
    );
    expect(choice.value).toBe(FACTORY_DEFAULT_ROLE_VALUE);
    expect(choice.options.map((option) => [option.label, option.selection])).toStrictEqual([
      ["Default", null],
      ["Codex · GPT-5.5", { instanceId: "codex", model: "gpt-5.5" }],
      ["Codex · GPT-5.5-MINI", { instanceId: "codex", model: "gpt-5.5-mini" }],
    ]);
    expect(choice.options.some((option) => option.unavailable)).toBe(false);
  });

  it("selects a stored selection the destination offers, keeping its options", () => {
    const stored = {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.5-mini",
      options: [{ id: "effort", value: "high" }],
    };
    const choice = factoryRoleChoice(DESTINATION, stored);
    const selected = choice.options.find((option) => option.value === choice.value);
    expect(selected?.selection).toBe(stored);
    expect(selected?.unavailable).toBe(false);
    expect(choice.options).toHaveLength(3);
  });

  it("flags a stored selection whose provider is missing as unavailable and keeps it", () => {
    const stored = { instanceId: ProviderInstanceId.make("claude_work"), model: "claude-opus-5-5" };
    const choice = factoryRoleChoice(DESTINATION, stored);
    const selected = choice.options.find((option) => option.value === choice.value);
    expect(selected).toMatchObject({ unavailable: true, selection: stored });
    expect(selected?.label).toContain("unavailable");
    // Nothing from another environment or a guessed replacement is added.
    expect(choice.options.filter((option) => !option.unavailable)).toHaveLength(3);
  });

  it("flags a stored selection on a disabled provider as unavailable", () => {
    const stored = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.5" };
    const choice = factoryRoleChoice([provider("codex", ["gpt-5.5"], { enabled: false })], stored);
    expect(choice.options.map((option) => option.unavailable)).toStrictEqual([false, true]);
    expect(choice.options[1]?.label).toBe("Codex · gpt-5.5 (unavailable)");
  });
});

const decode = Schema.decodeUnknownSync(FactoryProjectSettings);
const SETTINGS = decode({
  verifyCommand: { executable: "vp", args: ["test"] },
  blockingSeverities: ["medium"],
  highRiskEffort: "max",
});
const TARGET: FactorySettingsTarget = {
  environmentId: EnvironmentId.make("env-a"),
  projectId: ProjectId.make("project-a"),
};
const HELD: FactorySettingsAccess = { supported: true, connected: true, writePermitted: true };

const editedForm = (target = TARGET): FactorySettingsForm => {
  const draft = factorySettingsDraft(SETTINGS);
  return { target, draft: { ...draft, limits: { ...draft.limits, maxFixRounds: "5" } } };
};

describe("factorySettingsSave", () => {
  it.each([
    ["unsupported", { ...HELD, supported: false }, "hidden"],
    ["disconnected", { ...HELD, connected: false }, "read-only"],
    ["without settings:write", { ...HELD, writePermitted: false }, "read-only"],
  ] as const)("does not save when %s", (_, access, mode) => {
    expect(factorySettingsMode(access)).toBe(mode);
    expect(factorySettingsSave(TARGET, access, editedForm())).toStrictEqual({
      _tag: "Unavailable",
    });
  });

  it("saves for the section's own environment and project when everything is held", () => {
    expect(factorySettingsMode(HELD)).toBe("editable");
    const save = factorySettingsSave(TARGET, HELD, editedForm());
    expect(save).toStrictEqual({
      _tag: "Save",
      request: {
        environmentId: "env-a",
        input: {
          projectId: "project-a",
          settings: { ...SETTINGS, limits: { ...SETTINGS.limits, maxFixRounds: 5 } },
        },
      },
    });
  });

  it("never saves a draft loaded for another destination", () => {
    const other: FactorySettingsTarget = {
      environmentId: EnvironmentId.make("env-b"),
      projectId: ProjectId.make("project-a"),
    };
    expect(factorySettingsSave(other, HELD, editedForm())._tag).toBe("Unavailable");
    const otherProject = { ...TARGET, projectId: ProjectId.make("project-b") };
    expect(factorySettingsSave(otherProject, HELD, editedForm())._tag).toBe("Unavailable");
  });

  it("reports field errors and offers nothing to save for an invalid draft", () => {
    const form = editedForm();
    const save = factorySettingsSave(TARGET, HELD, {
      ...form,
      draft: { ...form.draft, limits: { ...form.draft.limits, maxReviewRounds: "11" } },
    });
    expect(save._tag).toBe("Invalid");
    expect(save._tag === "Invalid" ? Object.keys(save.errors) : []).toStrictEqual([
      "limits.maxReviewRounds",
    ]);
  });

  it("offers nothing to save for an unedited draft", () => {
    const form = { target: TARGET, draft: factorySettingsDraft(SETTINGS) };
    expect(factorySettingsSave(TARGET, HELD, form)._tag).toBe("Unavailable");
  });
});

describe("a role's options against what the destination offers", () => {
  const effort = {
    id: "reasoningEffort",
    label: "Effort",
    type: "select" as const,
    options: [{ id: "high", label: "High" }],
  };
  const tier = {
    id: "serviceTier",
    label: "Tier",
    type: "select" as const,
    options: [{ id: "priority", label: "Priority" }],
  };
  const offering = (
    capabilities: Readonly<Record<string, ReadonlyArray<typeof effort>>>,
    overrides: Partial<ServerProvider> = {},
  ) =>
    provider("codex", Object.keys(capabilities), {
      models: Object.entries(capabilities).map(([slug, optionDescriptors]) => ({
        slug,
        name: slug.toUpperCase(),
        isCustom: false,
        capabilities: { optionDescriptors },
      })),
      ...overrides,
    });
  const providers = [
    offering({
      both: [effort, tier],
      "both-again": [effort, tier],
      "effort-only": [effort],
      none: [],
    }),
  ];
  const stored = {
    instanceId: ProviderInstanceId.make("codex"),
    model: "both",
    options: [
      { id: "reasoningEffort", value: "high" },
      { id: "serviceTier", value: "priority" },
    ],
  };
  const settings = decode({
    verifyCommand: { executable: "vp", args: ["test"] },
    roles: { reviewer: stored },
  });

  it("reads descriptors only of a model the destination offers", () => {
    expect(factoryRoleDescriptors(providers, stored)).toEqual([effort, tier]);
    expect(factoryRoleDescriptors(providers, { ...stored, model: "none" })).toEqual([]);
    expect(factoryRoleDescriptors(providers, { ...stored, model: "gone" })).toEqual([]);
    expect(factoryRoleDescriptors(providers, null)).toEqual([]);
    expect(
      factoryRoleDescriptors(
        [offering({ both: [effort] }, { availability: "unavailable" })],
        stored,
      ),
    ).toEqual([]);
  });

  const effortOnly = { instanceId: ProviderInstanceId.make("codex"), model: "effort-only" };
  const pick = (draft: ReturnType<typeof factorySettingsDraft>, next: typeof effortOnly | null) =>
    chooseFactoryRoleModel(draft, "reviewer", next, factoryRoleDescriptors(providers, next));

  it("applies another model at once, keeping the option it offers and dropping the other", () => {
    const initial = factorySettingsDraft(settings);
    const next = factoryRoleChoice(providers, stored).options.find(
      (option) => option.label === "Codex · EFFORT-ONLY",
    );
    expect(next?.selection).toEqual(effortOnly);

    const draft = pick(initial, effortOnly);
    expect(draft.roles.reviewer).toEqual({
      ...effortOnly,
      options: [{ id: "reasoningEffort", value: "high" }],
    });
    expect(factoryRoleChoice(providers, draft.roles.reviewer).value).toBe(next?.value);
    const save = factorySettingsSave(TARGET, HELD, { target: TARGET, draft });
    expect(save._tag === "Save" ? save.request.input.settings.roles.reviewer : null).toEqual(
      draft.roles.reviewer,
    );
  });

  it("names the dropped options in one line, and shows none when nothing was dropped", () => {
    const draft = pick(factorySettingsDraft(settings), effortOnly);
    expect(factoryRoleDroppedOptionsText(providers, draft, "reviewer")).toBe(
      "Dropped, as the new model does not offer them: Tier: Priority.",
    );
    expect(
      factoryRoleDroppedOptionsText(providers, factorySettingsDraft(settings), "reviewer"),
    ).toBeUndefined();
    const lossless = pick(factorySettingsDraft(settings), {
      instanceId: ProviderInstanceId.make("codex"),
      model: "both-again",
    });
    expect(lossless.roles.reviewer?.options).toEqual(stored.options);
    expect(factoryRoleDroppedOptionsText(providers, lossless, "reviewer")).toBeUndefined();
    const toDefault = pick(factorySettingsDraft(settings), null);
    expect(toDefault.roles.reviewer).toBeNull();
    expect(factoryRoleDroppedOptionsText(providers, toDefault, "reviewer")).toBe(
      "Dropped, as the new model does not offer them: Effort: High, Tier: Priority.",
    );
  });

  it("brings the saved options back when the saved model is picked again before saving", () => {
    const initial = factorySettingsDraft(settings);
    const away = pick(pick(initial, effortOnly), null);
    const back = pick(away, { instanceId: stored.instanceId, model: stored.model });
    expect(back.roles.reviewer).toStrictEqual(stored);
    expect(factoryRoleDroppedOptionsText(providers, back, "reviewer")).toBeUndefined();
    expect(factorySettingsSave(TARGET, HELD, { target: TARGET, draft: back })._tag).toBe(
      "Unavailable",
    );
  });
});

describe("what a command field proposes", () => {
  const proposal = (id: string, purpose: "verify" | "setup" | "any") => ({
    id,
    label: id,
    source: "preset" as const,
    purpose,
    command: { executable: id, args: [] },
  });
  const discovery = {
    scripts: "found" as const,
    packageManager: "pnpm",
    lockfiles: ["pnpm-lock.yaml"],
    defaultSetup: null,
    proposals: [
      proposal("script", "any"),
      proposal("install", "setup"),
      proposal("test", "verify"),
    ],
    omittedScripts: 0,
  };

  it("lists what suits the field first, then what suits either, and never the other's", () => {
    expect(factoryFieldProposals(discovery, "verifyCommand").map(({ id }) => id)).toEqual([
      "test",
      "script",
    ]);
    expect(factoryFieldProposals(discovery, "setupCommand").map(({ id }) => id)).toEqual([
      "install",
      "script",
    ]);
    expect(factoryFieldProposals(null, "setupCommand")).toEqual([]);
  });

  it("says what the owner should know of how the checkout read, and nothing otherwise", () => {
    expect(factoryDiscoveryNote(null)).toBeUndefined();
    expect(factoryDiscoveryNote(discovery)).toBeUndefined();
    expect(factoryDiscoveryNote({ ...discovery, scripts: "unreadable" })).toContain(
      "could not read this project's package.json",
    );
    expect(factoryDiscoveryNote({ ...discovery, packageManager: null, lockfiles: [] })).toContain(
      "scripts use npm",
    );
    expect(
      factoryDiscoveryNote({ ...discovery, lockfiles: ["yarn.lock", "package-lock.json"] }),
    ).toContain("several lockfiles (yarn.lock, package-lock.json); commands use pnpm");
    expect(factoryDiscoveryNote({ ...discovery, omittedScripts: 1 })).toContain("1 more script is");
  });

  it("treats an emptied setup field as no command, and shows what that runs", () => {
    const withLockfile = {
      ...discovery,
      defaultSetup: { command: { executable: "npm", args: ["ci"] }, lockfile: "package-lock.json" },
    };
    const saved = factorySettingsDraft(
      decode({ ...SETTINGS, setupCommand: { executable: "make", args: ["deps"] } }),
    );
    const emptied = { ...saved, setupCommand: factoryCommandFromLine("") };
    const result = factorySettingsFromDraft(emptied);
    expect(result._tag === "Valid" ? result.settings.setupCommand : result).toBeNull();
    expect(factorySetupPlaceholder(withLockfile)).toBe("npm ci · from package-lock.json");
    expect(factorySetupHelp(withLockfile)).toBe(
      "Runs before each author starts. Leave it empty to use the lockfile's install command.",
    );

    // Without a lockfile, or two managers', an empty field runs nothing, and says only what it does.
    expect(factorySetupPlaceholder(discovery)).toBeUndefined();
    expect(factorySetupPlaceholder(null)).toBeUndefined();
    expect(factorySetupHelp(discovery)).toBe("Runs before each author starts.");
  });
});

describe("factoryMainCheckText", () => {
  const failed = {
    commit: "4ba55edd66b7c0ffee",
    passed: false,
    code: 127,
    timedOut: false,
    finishedAt: "2026-12-04T10:00:00.000Z",
  };
  const when = (finishedAt: string) => `at ${finishedAt}`;

  const hold = "Automatic and scheduled starts are on hold until a main check passes.";

  it("names the short commit, the exit code and when a failure finished", () => {
    expect(factoryMainCheckText(failed, when, true)).toBe(
      `The last main check failed on 4ba55ed with exit code 127, at 2026-12-04T10:00:00.000Z. ${hold}`,
    );
  });

  it("states a failure without the hold when nothing is held", () => {
    expect(factoryMainCheckText(failed, when, false)).toBe(
      "The last main check failed on 4ba55ed with exit code 127, at 2026-12-04T10:00:00.000Z.",
    );
  });

  it("says a failure without an exit code has none, and adds the hold only when held", () => {
    const noCode = { ...failed, code: null };
    expect(factoryMainCheckText(noCode, when, false)).toBe(
      "The last main check failed on 4ba55ed without an exit code, at 2026-12-04T10:00:00.000Z.",
    );
    expect(factoryMainCheckText(noCode, when, true)).toBe(
      `The last main check failed on 4ba55ed without an exit code, at 2026-12-04T10:00:00.000Z. ${hold}`,
    );
  });

  it("says a timeout timed out, names no exit code, and adds the hold only when held", () => {
    const timedOut = { ...failed, code: null, timedOut: true };
    expect(factoryMainCheckText(timedOut, when, false)).toBe(
      "The last main check timed out on 4ba55ed, at 2026-12-04T10:00:00.000Z.",
    );
    expect(factoryMainCheckText(timedOut, when, true)).toBe(
      `The last main check timed out on 4ba55ed, at 2026-12-04T10:00:00.000Z. ${hold}`,
    );
  });

  it("says a pass passed, without the hold either way", () => {
    const passed = { ...failed, passed: true, code: 0 };
    const text = "The last main check passed on 4ba55ed, at 2026-12-04T10:00:00.000Z.";
    expect(factoryMainCheckText(passed, when, false)).toBe(text);
    expect(factoryMainCheckText(passed, when, true)).toBe(text);
  });

  it("changes when a check fails again with the same outcome", () => {
    const again = { ...failed, finishedAt: "2026-12-04T10:05:00.000Z" };
    expect(factoryMainCheckText(again, when, true)).not.toBe(
      factoryMainCheckText(failed, when, true),
    );
  });

  it("says main has not been checked before its first check", () => {
    expect(factoryMainCheckText(null, when, false)).toBe("Main has not been checked yet.");
  });

  const startedAt = "2026-12-04T11:00:00.000Z";

  it("says a check is running on its short commit in place of the last result and the hold", () => {
    expect(
      factoryMainCheckText(failed, when, true, undefined, { commit: failed.commit, startedAt }),
    ).toBe("Main check running on 4ba55ed, started at 2026-12-04T11:00:00.000Z.");
    expect(
      factoryMainCheckText(null, when, false, undefined, { commit: failed.commit, startedAt }),
    ).toBe("Main check running on 4ba55ed, started at 2026-12-04T11:00:00.000Z.");
  });

  it("says a check is running before its commit is read", () => {
    expect(factoryMainCheckText(failed, when, true, undefined, { commit: null, startedAt })).toBe(
      "Main check running, started at 2026-12-04T11:00:00.000Z.",
    );
  });

  it("shows the last result again once nothing runs", () => {
    expect(factoryMainCheckText(failed, when, false, undefined, null)).toBe(
      "The last main check failed on 4ba55ed with exit code 127, at 2026-12-04T10:00:00.000Z.",
    );
  });
});

describe("factoryMainCheckOnHold", () => {
  const command = { executable: "vp", args: ["test"] };
  const result = (passed: boolean) => ({
    commit: "4ba55ed",
    passed,
    code: passed ? 0 : 1,
    timedOut: false,
    finishedAt: "2026-12-04T10:00:00.000Z",
  });

  const saved = (
    mainCheckCommand: typeof command | null,
    verifyCommand: typeof command | null = command,
  ) => ({
    mainCheckCommand,
    verifyCommand,
  });

  it("holds only while a main check's last run failed", () => {
    expect(factoryMainCheckOnHold(saved(command), result(false))).toBe(true);
    expect(factoryMainCheckOnHold(saved(command), result(true))).toBe(false);
    expect(factoryMainCheckOnHold(saved(command, null), result(false))).toBe(true);
  });

  it("holds on a failed check of the verify command when no main check command is saved", () => {
    expect(factoryMainCheckOnHold(saved(null), result(false))).toBe(true);
    expect(factoryMainCheckOnHold(saved(null), result(true))).toBe(false);
  });

  it("holds nothing with neither command saved", () => {
    expect(factoryMainCheckOnHold(saved(null, null), result(false))).toBe(false);
    expect(factoryMainCheckOnHold(saved(null, null), result(true))).toBe(false);
  });

  it("holds nothing before the settings or a first check are read", () => {
    expect(factoryMainCheckOnHold(undefined, result(false))).toBe(false);
    expect(factoryMainCheckOnHold(saved(command), null)).toBe(false);
    expect(factoryMainCheckOnHold(saved(command), undefined)).toBe(false);
  });
});

describe("factoryMainCheckPlaceholder", () => {
  it("shows the verify command an empty main check field runs", () => {
    expect(factoryMainCheckPlaceholder(factoryCommandFromLine("vp run fd:check"))).toBe(
      "vp run fd:check · from Verify",
    );
  });

  it("shows nothing while the verify field is empty too", () => {
    expect(factoryMainCheckPlaceholder(factoryCommandFromLine(""))).toBeUndefined();
  });
});

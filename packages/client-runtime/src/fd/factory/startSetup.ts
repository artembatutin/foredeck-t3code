import type { ModelSelection, ProviderInstanceId } from "@t3tools/contracts";
import type {
  FactoryCommand,
  FactoryCommandDiscovery,
  FactoryCommandProposal,
  FactoryProjectSettings,
} from "@t3tools/contracts/fd/factory";
import { msg } from "gt-i18n";

import {
  chooseFactoryCommandProposal,
  type FactorySettingsDraft,
  type FactorySettingsErrors,
  factorySettingsDraft,
  factorySettingsFromDraft,
} from "./settingsDraft.ts";
import { factoryFieldProposals } from "./settingsSection.ts";

/**
 * What a project still lacks before its first delivery can start, read from its Factory settings
 * and its default model. The verify command is the server's only settings precondition; the model
 * is the author's, which a planner and a reviewer without one of their own run on too.
 */
export interface FactoryStartSetupMissing {
  readonly verifyCommand: boolean;
  readonly model: boolean;
}

export const factoryStartSetupMissing = (
  settings: Pick<FactoryProjectSettings, "verifyCommand" | "roles">,
  projectDefaultModel: ModelSelection | null | undefined,
  /** Whether the project allows a provider; a model it turns off is no model for the author. */
  allows: (instanceId: ProviderInstanceId) => boolean = () => true,
): FactoryStartSetupMissing => {
  const author = settings.roles.author ?? projectDefaultModel ?? null;
  return {
    verifyCommand: settings.verifyCommand === null,
    model: author === null || !allows(author.instanceId),
  };
};

export const factoryStartSetupNeeded = (missing: FactoryStartSetupMissing): boolean =>
  missing.verifyCommand || missing.model;

/** One sentence naming what is missing, the same on every client; null when nothing is. */
export const factoryStartSetupText = (missing: FactoryStartSetupMissing) =>
  missing.verifyCommand && missing.model
    ? msg("Factory needs a verify command and a model for its author before it can deliver.")
    : missing.verifyCommand
      ? msg("Factory needs a verify command for this project before it can deliver.")
      : missing.model
        ? msg("Factory needs a model for its author before it can deliver.")
        : null;

/** The in-place setup's own copy in the start dialog and sheet, the same on each client. */
export const FACTORY_START_SETUP_TEXT = {
  save: msg("Save and deliver"),
  saveParent: msg("Save and deliver as parent"),
  readOnly: msg("This connection cannot change Factory settings."),
  openSettings: msg("Open Factory settings"),
  verifyTitle: msg("Verify command"),
  verifyDescription: msg("Runs in the delivery's worktree after each change."),
};

/** The script names a verify field starts on, most specific first. */
const PRESELECTED_SCRIPTS = ["verify", "check", "test"];

/**
 * The command the verify field starts on: the project's own script named verify, check or test,
 * in that order. A preset is offered but never chosen for the owner, and nothing saves it.
 */
export const factoryVerifyPreselection = (
  discovery: FactoryCommandDiscovery | null,
): FactoryCommandProposal | undefined => {
  const scripts = factoryFieldProposals(discovery, "verifyCommand").filter(
    ({ source }) => source === "script",
  );
  for (const name of PRESELECTED_SCRIPTS) {
    const found = scripts.find(({ id }) => id === `script:${name}`);
    if (found !== undefined) return found;
  }
  return undefined;
};

/**
 * The draft the in-place fields edit: the settings as read, with the preselected script filled into
 * an empty verify field. The owner's own edits replace it; until one touches the verify field, that
 * field still follows a discovery that answers after another field was edited.
 */
export const factoryStartSetupDraft = (
  settings: FactoryProjectSettings,
  discovery: FactoryCommandDiscovery | null,
  edited?: { readonly draft: FactorySettingsDraft; readonly verifyTouched: boolean } | null,
): FactorySettingsDraft => {
  const read = factorySettingsDraft(settings);
  const preselected = factoryVerifyPreselection(discovery);
  const start =
    settings.verifyCommand !== null || preselected === undefined
      ? read
      : chooseFactoryCommandProposal(
          read,
          "verifyCommand",
          preselected,
          factoryFieldProposals(discovery, "verifyCommand"),
        );
  if (edited === undefined || edited === null) return start;
  return edited.verifyTouched
    ? edited.draft
    : {
        ...edited.draft,
        verifyCommand: start.verifyCommand,
        customCommands: start.customCommands,
      };
};

/** What the in-place save changes; a key left out is not touched. */
export interface FactoryStartSetupFix {
  readonly verifyCommand?: FactoryCommand;
  readonly authorModel?: ModelSelection;
}

export type FactoryStartSetupSave =
  | { readonly _tag: "Save"; readonly fix: FactoryStartSetupFix }
  | { readonly _tag: "Invalid"; readonly errors: FactorySettingsErrors }
  /** A missing step is still empty. */
  | { readonly _tag: "Incomplete" };

/** What "Save and deliver" would save: only the steps that were missing, each once it is filled. */
export const factoryStartSetupSave = (
  missing: FactoryStartSetupMissing,
  draft: FactorySettingsDraft,
): FactoryStartSetupSave => {
  const result = factorySettingsFromDraft(draft);
  if (result._tag === "Invalid") return result;
  const { verifyCommand, roles } = result.settings;
  if ((missing.verifyCommand && verifyCommand === null) || (missing.model && roles.author === null))
    return { _tag: "Incomplete" };
  return {
    _tag: "Save",
    fix: {
      ...(missing.verifyCommand && verifyCommand !== null ? { verifyCommand } : {}),
      ...(missing.model && roles.author !== null ? { authorModel: roles.author } : {}),
    },
  };
};

/**
 * The settings object a save sends: the freshly read one with only what the fix names replaced.
 * `factory.settings.set` replaces the whole object, so a role, limit or pipeline edited elsewhere
 * since this client last read them is kept as the server holds it now.
 */
export const factoryStartSetupSettings = (
  fresh: FactoryProjectSettings,
  fix: FactoryStartSetupFix,
): FactoryProjectSettings => ({
  ...fresh,
  ...(fix.verifyCommand === undefined ? {} : { verifyCommand: fix.verifyCommand }),
  ...(fix.authorModel === undefined ? {} : { roles: { ...fresh.roles, author: fix.authorModel } }),
});

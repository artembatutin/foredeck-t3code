import {
  type FactoryCommandName,
  type FactoryRoleName,
  type FactoryRolePendingModel,
  type FactorySettingsDraft,
  type FactorySettingsErrors,
  factoryRoleOptionControls,
  factorySettingsDraftChanged,
  factorySettingsFromDraft,
} from "./settingsDraft.ts";
import {
  type EnvironmentId,
  type ModelSelection,
  type ProjectId,
  type ProviderOptionDescriptor,
  resolveProjectProviderInstanceEnabled,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import type {
  FactoryCommandDiscovery,
  FactoryCommandProposal,
  FactoryMainCheckResult,
  FactoryMainCheckRunning,
  FactoryProjectSettings,
  FactorySettingsSetInput,
} from "@t3tools/contracts/fd/factory";
import { mFallback, msg, plural, part } from "gt-i18n";
import type { M } from "gt-i18n";

import { resolveProviderInstanceDisplayName } from "../../state/providerInstanceDisplay.ts";
import { factoryCommandLine } from "./commandLine.ts";
import { shortCommit } from "./model.ts";

/**
 * The destination's providers as the project sees them: a provider the project turns off is not
 * offered to its roles, and one it turns on is. Unchanged until the settings are read.
 */
export const factoryProjectProviders = (
  providers: ReadonlyArray<ServerProvider>,
  settings: Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides"> | undefined,
  projectId: ProjectId,
): ReadonlyArray<ServerProvider> =>
  settings === undefined
    ? providers
    : providers.map((provider) => {
        const enabled = resolveProjectProviderInstanceEnabled(
          settings,
          projectId,
          provider.instanceId,
        );
        return enabled === provider.enabled ? provider : { ...provider, enabled };
      });

/** What a role choice reads of each provider instance the destination reports. */
const deriveProviderInstanceEntries = (providers: ReadonlyArray<ServerProvider>) =>
  providers.map((snapshot) => ({
    instanceId: snapshot.instanceId,
    displayName: resolveProviderInstanceDisplayName(snapshot),
    enabled: snapshot.enabled,
    isAvailable: snapshot.availability !== "unavailable",
    models: snapshot.models,
  }));

/** The project member, on its owning environment, whose Factory settings a section edits. */
export interface FactorySettingsTarget {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}

/** What the section reads of its destination. */
export interface FactorySettingsAccess {
  readonly supported: boolean;
  readonly connected: boolean;
  /** Whether this session holds settings:write on the destination. */
  readonly writePermitted: boolean;
}

/** Hidden on a server without Factory; editable only while connected with the write grant. */
export type FactorySettingsMode = "hidden" | "read-only" | "editable";

export const factorySettingsMode = (access: FactorySettingsAccess): FactorySettingsMode =>
  !access.supported
    ? "hidden"
    : access.connected && access.writePermitted
      ? "editable"
      : "read-only";

/** A draft and the destination it was loaded from. */
export interface FactorySettingsForm {
  readonly target: FactorySettingsTarget;
  readonly draft: FactorySettingsDraft;
}

export type FactorySettingsSave =
  | {
      readonly _tag: "Save";
      readonly request: {
        readonly environmentId: EnvironmentId;
        readonly input: FactorySettingsSetInput;
      };
    }
  | { readonly _tag: "Invalid"; readonly errors: FactorySettingsErrors }
  /** Not editable here, nothing a save would change, or a draft from another destination. */
  | { readonly _tag: "Unavailable" };

const sameTarget = (left: FactorySettingsTarget, right: FactorySettingsTarget) =>
  left.environmentId === right.environmentId && left.projectId === right.projectId;

/**
 * What saving the form would do. The request always names the section's own environment and
 * project, and a draft loaded for another destination is never saved into this one. A model change
 * still waiting on the owner's choice is not saved: its role saves what it had.
 */
export const factorySettingsSave = (
  target: FactorySettingsTarget,
  access: FactorySettingsAccess,
  form: FactorySettingsForm,
): FactorySettingsSave => {
  if (factorySettingsMode(access) !== "editable" || !sameTarget(target, form.target)) {
    return { _tag: "Unavailable" };
  }
  const result = factorySettingsFromDraft(form.draft);
  if (result._tag === "Invalid") return result;
  if (!factorySettingsDraftChanged(form.draft)) return { _tag: "Unavailable" };
  return {
    _tag: "Save",
    request: {
      environmentId: target.environmentId,
      input: { projectId: target.projectId, settings: result.settings },
    },
  };
};

/** The choice value of the default model, which saves null. */
export const FACTORY_DEFAULT_ROLE_VALUE = "default";

export interface FactoryRoleOption {
  readonly value: string;
  readonly label: string;
  readonly selection: ModelSelection | null;
  /** A stored selection the destination no longer offers, kept as stored. */
  readonly unavailable: boolean;
}

export interface FactoryRoleChoice {
  readonly value: string;
  readonly options: ReadonlyArray<FactoryRoleOption>;
}

const roleValue = (instanceId: string, model: string) => JSON.stringify([instanceId, model]);

/**
 * A role's model choices from the destination's providers: the default, then each offered model.
 * A stored selection it no longer offers is listed as unavailable, never replaced. `value` shows
 * a pending model once one is chosen, though the role still saves its stored selection.
 */
export function factoryRoleChoice(
  providers: ReadonlyArray<ServerProvider>,
  stored: ModelSelection | null,
  pending?: FactoryRolePendingModel,
  resolve: M = mFallback,
): FactoryRoleChoice {
  const entries = deriveProviderInstanceEntries(providers);
  const offered = entries.filter((entry) => entry.enabled && entry.isAvailable);
  const options: Array<FactoryRoleOption> = [
    {
      value: FACTORY_DEFAULT_ROLE_VALUE,
      label: resolve(msg({ context: "default model choice" })`Default`),
      selection: null,
      unavailable: false,
    },
  ];
  for (const entry of offered) {
    for (const model of entry.models) {
      const value = roleValue(entry.instanceId, model.slug);
      const isStored = stored?.instanceId === entry.instanceId && stored.model === model.slug;
      options.push({
        value,
        label: `${entry.displayName} · ${model.name}`,
        selection: isStored ? stored : { instanceId: entry.instanceId, model: model.slug },
        unavailable: false,
      });
    }
  }
  const valueOf = (selection: ModelSelection | null) =>
    selection === null
      ? FACTORY_DEFAULT_ROLE_VALUE
      : roleValue(selection.instanceId, selection.model);
  if (stored !== null && !options.some((option) => option.value === valueOf(stored))) {
    const known = entries.find((entry) => entry.instanceId === stored.instanceId);
    options.push({
      value: valueOf(stored),
      label: resolve(
        msg`${{ provider: known?.displayName ?? stored.instanceId }} · ${{ model: stored.model }} (unavailable)`,
      ),
      selection: stored,
      unavailable: true,
    });
  }
  return { value: valueOf(pending === undefined ? stored : pending.selection), options };
}

/**
 * The models "Run on another model" offers a stage that waits for `limited`'s usage limit: every
 * model the role picker offers the project, but that one.
 */
export const factoryOtherModelChoices = (
  providers: ReadonlyArray<ServerProvider>,
  limited: { readonly instanceId: string; readonly model: string },
  resolve: M = mFallback,
): ReadonlyArray<FactoryRoleOption & { readonly selection: ModelSelection }> =>
  factoryRoleChoice(providers, null, undefined, resolve).options.flatMap((option) =>
    option.selection === null ||
    (option.selection.instanceId === limited.instanceId && option.selection.model === limited.model)
      ? []
      : [{ ...option, selection: option.selection }],
  );

/** A custom reviewer's model choices; its default is the reviewer role's model. */
export const factoryReviewerModelChoice = (
  providers: ReadonlyArray<ServerProvider>,
  stored: ModelSelection | null,
  resolve: M = mFallback,
): FactoryRoleChoice => {
  const choice = factoryRoleChoice(providers, stored, undefined, resolve);
  return {
    ...choice,
    options: choice.options.map((option) =>
      option.value === FACTORY_DEFAULT_ROLE_VALUE
        ? { ...option, label: resolve(msg("Default (reviewer's model)")) }
        : option,
    ),
  };
};

/** What a role's model describes on the destination; none for a model it does not offer. */
export const factoryRoleDescriptors = (
  providers: ReadonlyArray<ServerProvider>,
  selection: ModelSelection | null,
): ReadonlyArray<ProviderOptionDescriptor> =>
  selection === null
    ? []
    : (deriveProviderInstanceEntries(providers)
        .filter((entry) => entry.enabled && entry.isAvailable)
        .find((entry) => entry.instanceId === selection.instanceId)
        ?.models.find((model) => model.slug === selection.model)?.capabilities?.optionDescriptors ??
      []);

/** A saved option as the decision about a pending model names it. */
interface FactoryPendingModelOption {
  readonly id: string;
  readonly value: string;
  /** Whether the pending model offers it as saved. */
  readonly offered: boolean;
}

/** What the owner decides before a pending model takes effect. */
interface FactoryPendingModelView {
  /** The model the role keeps and saves until they decide. */
  readonly currentLabel: string;
  readonly nextLabel: string;
  readonly options: ReadonlyArray<FactoryPendingModelOption>;
  /** False for the default model, which carries no options. */
  readonly canKeepOptions: boolean;
}

/** The decision a role owes, or null when it owes none. */
export const factoryPendingModelView = (
  providers: ReadonlyArray<ServerProvider>,
  draft: FactorySettingsDraft,
  role: FactoryRoleName,
  resolve: M = mFallback,
): FactoryPendingModelView | null => {
  const pending = draft.pendingRoles[role];
  const current = draft.roles[role];
  if (pending === undefined || current === null) return null;
  const choice = factoryRoleChoice(providers, current, pending, resolve);
  const labelOf = (value: string) =>
    choice.options.find((option) => option.value === value)?.label ?? value;
  const { selection: next } = pending;
  const carried: ModelSelection | null =
    next === null ? null : { ...next, options: current.options ?? [] };
  const controls = factoryRoleOptionControls(
    carried,
    factoryRoleDescriptors(providers, next),
    resolve,
  );
  return {
    currentLabel: labelOf(roleValue(current.instanceId, current.model)),
    nextLabel: labelOf(choice.value),
    options: (current.options ?? []).map(({ id, value }) => ({
      id,
      value:
        typeof value === "string"
          ? value
          : value
            ? resolve(msg({ context: "option value" })`On`)
            : resolve(msg({ context: "option value" })`Off`),
      offered: controls.some((control) => control.id === id && !control.unsupported),
    })),
    canKeepOptions: next !== null,
  };
};

/** What one command field offers: what suits it, then what suits either. */
export const factoryFieldProposals = (
  discovery: FactoryCommandDiscovery | null,
  name: FactoryCommandName,
): ReadonlyArray<FactoryCommandProposal> => {
  if (discovery === null) return [];
  // A main check runs a project's tests as verify does, so verify's proposals suit it.
  const wanted = name === "setupCommand" ? "setup" : "verify";
  return [
    ...discovery.proposals.filter(({ purpose }) => purpose === wanted),
    ...discovery.proposals.filter(({ purpose }) => purpose === "any"),
  ];
};

/**
 * What an empty setup field runs: the install of the lockfile the checkout holds, and that
 * lockfile. Undefined without one, or before discovery answers.
 */
export const factorySetupPlaceholder = (
  discovery: FactoryCommandDiscovery | null,
  resolve: M = mFallback,
): string | undefined => {
  const setup = discovery?.defaultSetup ?? null;
  if (setup === null) return undefined;
  const command = factoryCommandLine(setup.command);
  return resolve(
    msg({
      context: "a command, then the lockfile it comes from",
    })`${{ command }} · from ${{ lockfile: setup.lockfile }}`,
  );
};

/** The setup field's help: what it does, and what leaving it empty runs when that is something. */
export const factorySetupHelp = (
  discovery: FactoryCommandDiscovery | null,
  resolve: M = mFallback,
): string =>
  (discovery?.defaultSetup ?? null) === null
    ? resolve(msg("Runs before each author starts."))
    : resolve(
        msg(
          "Runs before each author starts. Leave it empty to use the lockfile's install command.",
        ),
      );

/** What the owner should know of how discovery read the checkout; undefined when nothing. */
export const factoryDiscoveryNote = (
  discovery: FactoryCommandDiscovery | null,
  resolve: M = mFallback,
) => {
  if (discovery === null) return undefined;
  const notes: Array<string> = [];
  if (discovery.scripts === "unreadable") {
    notes.push(
      resolve(msg("Factory could not read this project's package.json, so it lists no scripts.")),
    );
  }
  if (discovery.scripts === "found" && discovery.packageManager === null) {
    notes.push(
      resolve(msg("No lockfile says which package manager this project uses, so scripts use npm.")),
    );
  }
  if (discovery.lockfiles.length > 1) {
    notes.push(
      resolve(
        msg`This project has several lockfiles (${{ lockfiles: discovery.lockfiles.join(", ") }}); commands use ${{ packageManager: `${discovery.packageManager}` }}.`,
      ),
    );
  }
  const { omittedScripts } = discovery;
  if (omittedScripts > 0) {
    notes.push(
      resolve(
        msg`${plural({ omittedScripts }, { one: part`${{ omittedScripts }} more script is not listed; enter one below.`, other: part`${{ omittedScripts }} more scripts are not listed; enter one below.` })}`,
      ),
    );
  }
  return notes.length === 0 ? undefined : notes.join(" ");
};

/**
 * The project's last main check as one line: the outcome on its short commit, when it finished
 * through the caller's `when`, and for a failure its exit code or that it timed out. `held`, from
 * `factoryMainCheckOnHold`, adds that automatic and scheduled starts wait for a passing check. While a check
 * is `running`, the line says so in place of the last result.
 */
export const factoryMainCheckText = (
  last: FactoryMainCheckResult | null,
  when: (at: string) => string,
  held: boolean,
  resolve: M = mFallback,
  running: FactoryMainCheckRunning | null = null,
): string => {
  if (running !== null) {
    const time = when(running.startedAt);
    if (running.commit === null) return resolve(msg`Main check running, started ${{ time }}.`);
    const commit = shortCommit(running.commit);
    return resolve(msg`Main check running on ${{ commit }}, started ${{ time }}.`);
  }
  if (last === null) return resolve(msg("Main has not been checked yet."));
  const commit = shortCommit(last.commit);
  const time = when(last.finishedAt);
  if (last.passed) return resolve(msg`The last main check passed on ${{ commit }}, ${{ time }}.`);
  const result = last.timedOut
    ? resolve(msg`The last main check timed out on ${{ commit }}, ${{ time }}.`)
    : last.code === null
      ? resolve(msg`The last main check failed on ${{ commit }} without an exit code, ${{ time }}.`)
      : resolve(
          msg`The last main check failed on ${{ commit }} with exit code ${{ code: last.code }}, ${{ time }}.`,
        );
  if (!held) return result;
  return `${result} ${resolve(msg("Automatic and scheduled starts are on hold until a main check passes."))}`;
};

/** Whether automatic and scheduled starts are held: a main check command is saved and its last run failed. */
export const factoryMainCheckOnHold = (
  settings: Pick<FactoryProjectSettings, "mainCheckCommand"> | null | undefined,
  last: FactoryMainCheckResult | null | undefined,
): boolean =>
  settings !== null &&
  settings !== undefined &&
  settings.mainCheckCommand !== null &&
  last !== null &&
  last !== undefined &&
  !last.passed;

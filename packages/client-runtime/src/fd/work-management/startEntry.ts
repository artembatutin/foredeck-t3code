import {
  type ModelSelection,
  type ProjectId,
  resolveProjectProviderInstanceEnabled,
  type ServerProvider,
  type ServerSettings,
  type ThreadId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { msg } from "gt-i18n";

import { resolveProviderInstanceDisplayName } from "../../state/providerInstanceDisplay.ts";

/** How Work's start dialog and sheet explain the thread path, the same on each client. */
export const WORK_START_THREAD_TEXT = {
  title: msg("Work on it in a thread"),
  body: msg("An agent works on the item in a thread you can follow and steer."),
};

/** How an item leads to work on it: Start, which opens the dialog or sheet, and its open thread. */
export interface WorkStartEntry {
  /**
   * Whether Start is offered. An open thread never hides it: a second attempt starts there too.
   * An item another feature holds offers neither Start nor Continue.
   */
  readonly start: boolean;
  /** The open thread Continue goes to; null when the item has none. */
  readonly continueThreadId: ThreadId | null;
  /**
   * What the item leads with: Mark done where the item's work is finished, nothing more on a
   * closed item, otherwise Continue or Start; null when it leads with none.
   */
  readonly primary: "mark-done" | "continue" | "start" | null;
}

/**
 * What another feature says of an item it holds, as the item section Work is given answers. Work
 * never imports the feature; it reads only this.
 */
export interface WorkItemHold {
  /** Whether the feature has the item in hand, so its own card leads and Work's threads offer nothing. */
  readonly held: boolean;
  /** Whether the feature's card offers to start the item itself, so Work's Start does not lead. */
  readonly offersStart: boolean;
  /** Whether the feature launched the thread, which Work offers no Unlink for while it holds the item. */
  readonly launched: (threadId: ThreadId) => boolean;
}

export const workStartEntry = (input: {
  /** Whether this session may start threads on the item's environment. */
  readonly canStart: boolean;
  readonly openThreadId: ThreadId | null;
  /** Whether the item's top line offers Mark done. */
  readonly markDone?: boolean;
  /** Whether the item's status is done or cancelled. */
  readonly closed?: boolean;
  /** What another feature says of the item; null or absent while it says nothing. */
  readonly hold?: Pick<WorkItemHold, "held" | "offersStart"> | null;
}): WorkStartEntry => {
  if (input.hold?.held === true) return { start: false, continueThreadId: null, primary: null };
  const startLeads = input.canStart && input.hold?.offersStart !== true;
  return {
    start: input.canStart,
    continueThreadId: input.openThreadId,
    primary: input.markDone
      ? "mark-done"
      : input.closed
        ? null
        : input.openThreadId !== null
          ? "continue"
          : startLeads
            ? "start"
            : null,
  };
};

/** Shown with the model choice where a thread start has no model to run on. */
export const WORK_START_MODEL_TEXT = {
  help: msg("This project has no default model. Choose the model this thread runs on."),
  label: msg("Thread model"),
  placeholder: msg("Choose a model"),
};

export interface WorkStartModelChoice {
  readonly value: string;
  readonly label: string;
  readonly selection: ModelSelection;
}

const modelValue = (selection: ModelSelection) =>
  JSON.stringify([selection.instanceId, selection.model]);

/** The choice a selection is, or null where the providers no longer offer it. */
export const workStartModelChoice = (
  choices: ReadonlyArray<WorkStartModelChoice>,
  selection: ModelSelection | null,
): WorkStartModelChoice | null =>
  selection === null
    ? null
    : (choices.find((choice) => choice.value === modelValue(selection)) ?? null);

/**
 * Whether the start asks for a model: the project names no default, or the server refused a start
 * this client's settings did not show as lacking one. False until the settings are read.
 */
export const workStartNeedsModel = (
  projectDefaultModel: ModelSelection | null | undefined,
  settingsRead: boolean,
  refused: boolean,
): boolean => refused || (settingsRead && (projectDefaultModel ?? null) === null);

/** A project's provider switches, from its resolved settings. */
export interface WorkStartProject {
  readonly projectId: ProjectId;
  readonly settings: Pick<
    ServerSettings,
    "providerInstances" | "projectSettingsOverrides" | "defaultModelSelection"
  >;
}

/** The project's default model, or null where the project turns its provider off, as the server skips it. */
export const workStartProjectDefault = ({
  projectId,
  settings,
}: WorkStartProject): ModelSelection | null =>
  settings.defaultModelSelection !== null &&
  resolveProjectProviderInstanceEnabled(
    settings,
    projectId,
    settings.defaultModelSelection.instanceId,
  )
    ? settings.defaultModelSelection
    : null;

/**
 * The models a thread start may name: every model of each provider the environment offers now
 * that the project, once known, allows.
 */
export const workStartModelChoices = (
  providers: ReadonlyArray<ServerProvider>,
  project?: WorkStartProject,
): ReadonlyArray<WorkStartModelChoice> =>
  providers
    .filter(
      (provider) =>
        provider.availability !== "unavailable" &&
        (project === undefined
          ? provider.enabled
          : resolveProjectProviderInstanceEnabled(
              project.settings,
              project.projectId,
              provider.instanceId,
            )),
    )
    .flatMap((provider) =>
      provider.models.map((model) => {
        const selection = { instanceId: provider.instanceId, model: model.slug };
        return {
          value: modelValue(selection),
          label: `${resolveProviderInstanceDisplayName(provider)} · ${model.name}`,
          selection,
        };
      }),
    );

/** Whether a start was refused because nothing names a model for the thread. */
export const workStartModelMissing = (cause: Cause.Cause<unknown>): boolean => {
  const error = Option.getOrNull(Cause.findErrorOption(cause)) as {
    readonly _tag?: unknown;
    readonly reason?: unknown;
  } | null;
  return (
    error !== null &&
    typeof error === "object" &&
    error._tag === "WorkError" &&
    error.reason === "model_missing"
  );
};

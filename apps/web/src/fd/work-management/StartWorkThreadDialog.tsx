import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { usesSharedCheckouts } from "@t3tools/client-runtime/fd/multirepo";
import {
  defaultWorkWorkspace,
  WORK_START_CHOICE_TEXT,
  WORK_START_MODEL_TEXT,
  workBranchPreview,
  type WorkStartChoice,
  workStartChoices,
  workStartModelChoice,
  workStartModelChoices,
  workStartModelLine,
  workStartModelMissing,
  workStartNeedsModel,
  workStartOpensOn,
  workStartProjectDefault,
  workStartThreadMode,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { WorkItemSummary } from "@t3tools/contracts/fd/work-management";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import { type ComponentType, type ReactNode, useState } from "react";

import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { Textarea } from "../../components/ui/textarea";
import { Toggle, ToggleGroup } from "../../components/ui/toggle-group";
import { useProjects, useServerConfigs } from "../../state/entities";
import { useEnvironmentProviders } from "../../state/environments";
import { newThreadId } from "../../lib/utils";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { workCommandError } from "./shared";
import { useWorkSupport, useWorkWritable, workCommands } from "./state";

export interface StartWorkThreadTarget {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly item: Pick<WorkItemSummary, "ref" | "kind" | "key" | "title"> &
    Partial<Pick<WorkItemSummary, "nativeType" | "labels">> & {
      /** The item's children, where known; any makes Start open on Break down. */
      readonly children?: ReadonlyArray<unknown>;
    };
  /** An open thread already linked to the item, offered as Continue. */
  readonly openThreadId: ThreadId | null;
}

/** What a start action offers: its body fields and its one footer button, if any. */
export interface StartWorkThreadPath {
  readonly fields: ReactNode;
  readonly primary: ReactNode;
}

/**
 * Deliver, which a feature offers as one of the dialog's choices. The route
 * passes it in, so Work never imports the feature. It keeps its own state and lays the dialog out
 * through `children`, with null when it offers nothing. `run` runs it under the dialog's pending
 * state: null closes the dialog, a text keeps it open showing that text.
 */
export type StartWorkThreadAction = ComponentType<{
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly item: StartWorkThreadTarget["item"];
  readonly disabled: boolean;
  readonly run: (action: () => Promise<string | null>) => Promise<void>;
  readonly children: (path: StartWorkThreadPath | null) => ReactNode;
}>;

export function StartWorkThreadDialog({
  target,
  action: Action,
  onOpenChange,
}: {
  target: StartWorkThreadTarget | null;
  action?: StartWorkThreadAction | undefined;
  onOpenChange: (open: boolean) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const projects = useProjects();
  const serverConfigs = useServerConfigs();
  const start = useAtomCommand(workCommands.startThread);
  const permitted = useWorkWritable(
    target?.environmentId ?? null,
    workCommands.startThread,
    "threads.start",
  );
  const project =
    target === null
      ? undefined
      : projects.find(
          (candidate) =>
            candidate.environmentId === target.environmentId && candidate.id === target.projectId,
        );
  const sharedCheckouts = usesSharedCheckouts(project);
  const settings = target === null ? undefined : serverConfigs.get(target.environmentId)?.settings;
  const resolved =
    settings === undefined || project === undefined
      ? undefined
      : resolveProjectSettings(settings, project.id, project).settings;
  const defaultWorkspace =
    resolved === undefined
      ? ("root" as const)
      : defaultWorkWorkspace({
          defaultThreadEnvMode: resolved.defaultThreadEnvMode,
          sharedCheckouts,
        });
  const providers = useEnvironmentProviders();
  const support = useWorkSupport();
  // A server that does not know Break down is not offered it.
  const breakdownOffered =
    target !== null &&
    support.get(target.environmentId)?.features.has("threads.breakdown") === true;
  // Null until the person picks one, so the dialog opens on the choice that fits the item.
  const [chosen, setChosen] = useState<WorkStartChoice | null>(null);
  const [planFirst, setPlanFirst] = useState(false);
  const [workspace, setWorkspace] = useState<"root" | "worktree">(defaultWorkspace);
  const [prompt, setPrompt] = useState("");
  // Which start is running; either one holds every control so nothing starts twice.
  const [running, setRunning] = useState<"thread" | "action" | null>(null);
  const pending = running !== null;
  const [error, setError] = useState<string | null>(null);
  const [model, setModel] = useState<ModelSelection | null>(null);
  // The server refused for want of a model this client's settings did not show as missing.
  const [modelRefused, setModelRefused] = useState(false);

  const [formFor, setFormFor] = useState({ target, defaultWorkspace });
  if (formFor.target !== target || formFor.defaultWorkspace !== defaultWorkspace) {
    setFormFor({ target, defaultWorkspace });
    if (target !== null) {
      setChosen(null);
      setPlanFirst(false);
      setWorkspace(defaultWorkspace);
      setPrompt("");
      setError(null);
      setModel(null);
      setModelRefused(false);
    }
  }
  // No model is chosen for the thread anywhere, so the dialog asks instead of the server guessing.
  const startProject =
    resolved === undefined || project == null
      ? undefined
      : { projectId: project.id, settings: resolved };
  const projectDefault =
    startProject === undefined ? undefined : workStartProjectDefault(startProject);
  const needsModel = workStartNeedsModel(projectDefault, startProject !== undefined, modelRefused);
  const environmentProviders = target === null ? [] : (providers.get(target.environmentId) ?? []);
  // The pick for this start alone; until one is made the thread runs on the project default.
  const modelChoices =
    needsModel || projectDefault != null
      ? workStartModelChoices(environmentProviders, startProject)
      : [];
  const modelLine =
    needsModel || startProject === undefined || projectDefault == null
      ? null
      : workStartModelLine(
          environmentProviders,
          startProject,
          model ?? projectDefault,
          projectDefault,
        );
  const modelChoice = workStartModelChoice(
    modelChoices,
    needsModel ? model : (model ?? projectDefault ?? null),
  );

  const openThread = (threadId: ThreadId) => {
    if (target === null) return;
    onOpenChange(false);
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(target.environmentId, threadId)),
    });
  };

  const submit = async (choice: Exclude<WorkStartChoice, "deliver">, force: boolean) => {
    if (target === null) return;
    // A Break down thread changes no file, so it always works in the project checkout.
    const offersWorkspace = choice === "thread";
    setRunning("thread");
    setError(null);
    const result = await start({
      environmentId: target.environmentId,
      input: {
        ref: target.item.ref,
        threadId: newThreadId(),
        creationSource: "web",
        mode: workStartThreadMode(choice, planFirst),
        workspaceStrategy:
          !offersWorkspace || workspace === "root" ? { type: "root" } : { type: "worktree" },
        ...(prompt.trim().length === 0 ? {} : { prompt: prompt.trim() }),
        ...(model !== null ? { modelSelection: model } : {}),
        force,
      },
    });
    setRunning(null);
    if (result._tag === "Success") openThread(result.value.threadId);
    else if (workStartModelMissing(result.cause)) setModelRefused(true);
    else setError(workCommandError(result));
  };

  const runAction = async (action: () => Promise<string | null>) => {
    setRunning("action");
    setError(null);
    const failure = await action();
    setRunning(null);
    if (failure === null) onOpenChange(false);
    else setError(failure);
  };

  const threadFields = (choice: Exclude<WorkStartChoice, "deliver">) => (
    <>
      <p className="text-muted-foreground text-xs">
        {messages(WORK_START_CHOICE_TEXT[choice].help)}
      </p>
      {choice === "thread" ? (
        <label className="flex items-start gap-2 text-sm">
          <Checkbox
            className="mt-0.5"
            aria-label={messages(WORK_START_CHOICE_TEXT.planFirst)}
            disabled={pending}
            checked={planFirst}
            onCheckedChange={(checked) => setPlanFirst(checked)}
          />
          <span className="space-y-0.5">
            <span className="block">{messages(WORK_START_CHOICE_TEXT.planFirst)}</span>
            <span className="block text-muted-foreground text-xs">
              {messages(WORK_START_CHOICE_TEXT.planFirstHelp)}
            </span>
          </span>
        </label>
      ) : null}
      {choice === "thread" ? (
        <div className="space-y-1.5">
          <ToggleGroup
            aria-label={gt({ context: "where the new thread works" })`Workspace`}
            className="w-full *:flex-1"
            value={[workspace]}
            onValueChange={(next) => {
              if (next[0] === "root" || next[0] === "worktree") setWorkspace(next[0]);
            }}
          >
            <Toggle value="root">
              <T>Project checkout</T>
            </Toggle>
            <Toggle value="worktree" disabled={sharedCheckouts}>
              <T>New worktree</T>
            </Toggle>
          </ToggleGroup>
          <p className="truncate text-muted-foreground text-xs">
            {workspace === "worktree" && target !== null
              ? gt`Branch ${{ branch: workBranchPreview(target.item) }}`
              : sharedCheckouts
                ? gt`This project's repositories use their shared checkouts.`
                : gt`Works in the project's main checkout.`}
          </p>
        </div>
      ) : null}
      <Textarea
        aria-label={gt`Extra instructions`}
        placeholder={gt`Extra instructions (optional)`}
        value={prompt}
        onChange={(event) => setPrompt(event.target.value)}
      />
      {needsModel || modelLine !== null ? (
        <label className="block space-y-1 text-xs">
          {needsModel ? (
            <span className="text-muted-foreground">{messages(WORK_START_MODEL_TEXT.help)}</span>
          ) : null}
          <Select
            value={modelChoice?.value ?? null}
            disabled={pending}
            onValueChange={(value) => {
              const choice = modelChoices.find((entry) => entry.value === value);
              if (choice !== undefined) setModel(choice.selection);
            }}
          >
            <SelectTrigger
              aria-label={messages(WORK_START_MODEL_TEXT.label)}
              size={modelLine === null ? "sm" : "xs"}
              variant={modelLine === null ? "default" : "ghost"}
            >
              <SelectValue>
                {modelLine !== null ? (
                  <span data-testid="start-model-line">{messages(modelLine)}</span>
                ) : (
                  (modelChoice?.label ?? messages(WORK_START_MODEL_TEXT.placeholder))
                )}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {modelChoices.map((choice) => (
                <SelectItem key={choice.value} value={choice.value}>
                  {choice.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </label>
      ) : null}
      {target?.openThreadId ? (
        <p className="text-muted-foreground text-xs">
          <T>A thread for this item is still open. Continue it, or start another attempt.</T>
        </p>
      ) : null}
      {!permitted ? (
        <p className="text-muted-foreground text-xs">
          <T>This connection cannot start threads on this environment right now.</T>
        </p>
      ) : null}
    </>
  );
  const threadPrimary = (choice: Exclude<WorkStartChoice, "deliver">) =>
    target?.openThreadId ? (
      <>
        <Button
          variant="outline"
          size="sm"
          disabled={pending || !permitted || (needsModel && model === null)}
          onClick={() => void submit(choice, true)}
        >
          <T>Start another</T>
        </Button>
        <Button size="sm" disabled={pending} onClick={() => openThread(target.openThreadId!)}>
          <T context="continue the open thread">Continue</T>
        </Button>
      </>
    ) : (
      <Button
        size="sm"
        disabled={pending || !permitted || (needsModel && model === null)}
        onClick={() => void submit(choice, false)}
      >
        {running === "thread"
          ? gt({ context: "a start is in progress" })`Starting…`
          : gt`Start thread`}
      </Button>
    );
  const layout = (offered: StartWorkThreadPath | null) => {
    const choices = workStartChoices({ breakdown: breakdownOffered, deliver: offered !== null });
    const choice =
      chosen !== null && choices.includes(chosen)
        ? chosen
        : target === null
          ? "thread"
          : workStartOpensOn(choices, target.item);
    const shown = choice === "deliver" ? offered : null;
    return (
      <>
        <DialogPanel>
          <div className="space-y-4">
            {choices.length < 2 ? null : (
              <ToggleGroup
                aria-label={gt({
                  context: "how the Start dialog starts work on an item",
                })`Start choice`}
                className="w-full *:flex-1"
                disabled={pending}
                value={[choice]}
                onValueChange={(next) => {
                  const picked = choices.find((entry) => entry === next[0]);
                  if (picked !== undefined) setChosen(picked);
                }}
              >
                {choices.map((entry) => (
                  <Toggle key={entry} value={entry}>
                    {messages(WORK_START_CHOICE_TEXT[entry].label)}
                  </Toggle>
                ))}
              </ToggleGroup>
            )}
            {shown !== null ? shown.fields : choice === "deliver" ? null : threadFields(choice)}
            {error ? <p className="text-destructive text-xs">{error}</p> : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button
            variant="outline"
            size="sm"
            disabled={pending}
            onClick={() => onOpenChange(false)}
          >
            <T>Cancel</T>
          </Button>
          {shown !== null ? shown.primary : choice === "deliver" ? null : threadPrimary(choice)}
        </DialogFooter>
      </>
    );
  };
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(next) => (pending ? undefined : onOpenChange(next))}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T context="title of the dialog that starts work on an item">
              Start <Var>{target?.item.key}</Var>
            </T>
          </DialogTitle>
          <DialogDescription>{target?.item.title}</DialogDescription>
        </DialogHeader>
        {Action && target !== null ? (
          <Action
            environmentId={target.environmentId}
            projectId={target.projectId}
            item={target.item}
            disabled={pending}
            run={runAction}
          >
            {layout}
          </Action>
        ) : (
          layout(null)
        )}
      </DialogPopup>
    </Dialog>
  );
}

import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { usesSharedCheckouts } from "@t3tools/client-runtime/fd/multirepo";
import {
  defaultWorkWorkspace,
  WORK_START_MODEL_TEXT,
  WORK_START_THREAD_TEXT,
  workBranchPreview,
  workStartModelChoice,
  workStartModelChoices,
  workStartModelMissing,
  workStartNeedsModel,
  workStartProjectDefault,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId, ModelSelection, ProjectId, ThreadId } from "@t3tools/contracts";
import type { WorkItemSummary, WorkThreadMode } from "@t3tools/contracts/fd/work-management";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { useNavigate } from "@tanstack/react-router";
import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react";
import { type ComponentType, type ReactNode, useState } from "react";

import { Button } from "../../components/ui/button";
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

const MODES: ReadonlyArray<{ value: WorkThreadMode; label: string | Msg; help: string }> = [
  {
    value: "scope",
    label: msg({ context: "thread mode that investigates without changing files" })`Scope`,
    help: msg("Investigate and reply with a plan; no file changes."),
  },
  {
    value: "plan",
    label: msg({ context: "thread mode that writes a plan and stops" })`Plan`,
    help: msg("Write a plan, then stop and ask."),
  },
  {
    value: "implement",
    label: msg({ context: "thread mode that does the work" })`Implement`,
    help: msg("Do the work and open one pull request."),
  },
  {
    value: "breakdown",
    label: msg({ context: "thread mode that proposes an item's child items" })`Break down`,
    help: msg("Propose child items to review; nothing is created until you choose."),
  },
];

export interface StartWorkThreadTarget {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly item: Pick<WorkItemSummary, "ref" | "kind" | "key" | "title">;
  /** An open thread already linked to the item, offered as Continue. */
  readonly openThreadId: ThreadId | null;
}

/** What a start action offers: its body fields and its one footer button, if any. */
export interface StartWorkThreadPath {
  readonly fields: ReactNode;
  readonly primary: ReactNode;
}

/**
 * Another way to start the item, which a feature offers as the dialog's second path. The route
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
  const modes = MODES.filter(
    (entry) =>
      entry.value !== "breakdown" ||
      (target !== null &&
        support.get(target.environmentId)?.features.has("threads.breakdown") === true),
  );
  const [chosenMode, setMode] = useState<WorkThreadMode>("implement");
  const mode = modes.some((entry) => entry.value === chosenMode) ? chosenMode : "implement";
  // A Break down thread changes no file, so it always works in the project checkout.
  const offersWorkspace = mode !== "breakdown";
  const [workspace, setWorkspace] = useState<"root" | "worktree">(defaultWorkspace);
  const [prompt, setPrompt] = useState("");
  // Which start is running; either one holds every control so nothing starts twice.
  const [running, setRunning] = useState<"thread" | "action" | null>(null);
  const pending = running !== null;
  const [error, setError] = useState<string | null>(null);
  const [model, setModel] = useState<ModelSelection | null>(null);
  // The server refused for want of a model this client's settings did not show as missing.
  const [modelRefused, setModelRefused] = useState(false);
  // The action's path opens first whenever it offers one.
  const [path, setPath] = useState<"action" | "thread">("action");

  const [formFor, setFormFor] = useState({ target, defaultWorkspace });
  if (formFor.target !== target || formFor.defaultWorkspace !== defaultWorkspace) {
    setFormFor({ target, defaultWorkspace });
    if (target !== null) {
      setMode("implement");
      setWorkspace(defaultWorkspace);
      setPrompt("");
      setError(null);
      setModel(null);
      setModelRefused(false);
      setPath("action");
    }
  }
  // No model is chosen for the thread anywhere, so the dialog asks instead of the server guessing.
  const startProject =
    resolved === undefined || project == null
      ? undefined
      : { projectId: project.id, settings: resolved };
  const needsModel = workStartNeedsModel(
    startProject === undefined ? undefined : workStartProjectDefault(startProject),
    startProject !== undefined,
    modelRefused,
  );
  const modelChoices =
    target === null || !needsModel
      ? []
      : workStartModelChoices(providers.get(target.environmentId) ?? [], startProject);
  const modelChoice = workStartModelChoice(modelChoices, model);

  const openThread = (threadId: ThreadId) => {
    if (target === null) return;
    onOpenChange(false);
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(target.environmentId, threadId)),
    });
  };

  const submit = async (force: boolean) => {
    if (target === null) return;
    setRunning("thread");
    setError(null);
    const result = await start({
      environmentId: target.environmentId,
      input: {
        ref: target.item.ref,
        threadId: newThreadId(),
        creationSource: "web",
        mode,
        workspaceStrategy:
          !offersWorkspace || workspace === "root" ? { type: "root" } : { type: "worktree" },
        ...(prompt.trim().length === 0 ? {} : { prompt: prompt.trim() }),
        ...(needsModel && model !== null ? { modelSelection: model } : {}),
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

  const help = modes.find((entry) => entry.value === mode)?.help;
  const threadFields = (
    <>
      <p className="text-muted-foreground text-xs">{messages(WORK_START_THREAD_TEXT.body)}</p>
      <div className="space-y-1.5">
        <ToggleGroup
          aria-label={gt`Thread mode`}
          className="w-full *:flex-1"
          value={[mode]}
          onValueChange={(next) => {
            const value = modes.find((entry) => entry.value === next[0]);
            if (value) setMode(value.value);
          }}
        >
          {modes.map((entry) => (
            <Toggle key={entry.value} value={entry.value}>
              {messages(entry.label)}
            </Toggle>
          ))}
        </ToggleGroup>
        <p className="text-muted-foreground text-xs">
          {help === undefined ? null : messages(help)}
        </p>
      </div>
      {offersWorkspace ? (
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
      {needsModel ? (
        <label className="block space-y-1 text-xs">
          <span className="text-muted-foreground">{messages(WORK_START_MODEL_TEXT.help)}</span>
          <Select
            value={modelChoice?.value ?? null}
            disabled={pending}
            onValueChange={(value) => {
              const choice = modelChoices.find((entry) => entry.value === value);
              if (choice !== undefined) setModel(choice.selection);
            }}
          >
            <SelectTrigger aria-label={messages(WORK_START_MODEL_TEXT.label)} size="sm">
              <SelectValue>
                {modelChoice?.label ?? messages(WORK_START_MODEL_TEXT.placeholder)}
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
  const threadPrimary = target?.openThreadId ? (
    <>
      <Button
        variant="outline"
        size="sm"
        disabled={pending || !permitted || (needsModel && model === null)}
        onClick={() => void submit(true)}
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
      onClick={() => void submit(false)}
    >
      {running === "thread"
        ? gt({ context: "a start is in progress" })`Starting…`
        : gt`Start thread`}
    </Button>
  );
  const layout = (offered: StartWorkThreadPath | null) => {
    const shown = offered === null || path === "thread" ? null : offered;
    return (
      <>
        <DialogPanel>
          <div className="space-y-4">
            {offered === null ? null : (
              <ToggleGroup
                aria-label={gt({
                  context: "how the Start dialog starts work on an item",
                })`Start path`}
                className="w-full *:flex-1"
                disabled={pending}
                value={[shown === null ? "thread" : "action"]}
                onValueChange={(next) => {
                  if (next[0] === "action" || next[0] === "thread") setPath(next[0]);
                }}
              >
                <Toggle value="action">
                  <T>Deliver with Factory</T>
                </Toggle>
                <Toggle value="thread">
                  <T>Work in a thread</T>
                </Toggle>
              </ToggleGroup>
            )}
            {shown === null ? threadFields : shown.fields}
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
          {shown === null ? threadPrimary : shown.primary}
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

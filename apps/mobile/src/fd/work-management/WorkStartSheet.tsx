import { usesSharedCheckouts } from "@t3tools/client-runtime/fd/multirepo";
import {
  defaultWorkWorkspace,
  runStateOf,
  WORK_START_MODEL_TEXT,
  WORK_START_THREAD_TEXT,
  workBranchPreview,
  workStartModelChoice,
  workStartModelChoices,
  workStartModelMissing,
  workStartNeedsModel,
  workStartProjectDefault,
  workWriteOutcome,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId, ModelSelection, ProjectId, ServerProvider } from "@t3tools/contracts";
import type { WorkItemSummary, WorkThreadMode } from "@t3tools/contracts/fd/work-management";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { type StaticScreenProps, useNavigation } from "@react-navigation/native";
import { msg, useGT, useMessages, type Msg } from "gt-react-native";
import { useAtomValue } from "@effect/atom-react";
import { type ComponentType, useState } from "react";
import { Pressable, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListSection } from "../../components/ui/ListSection";
import { Menu } from "../../components/ui/Menu";
import { Notice } from "../../components/ui/Notice";
import { useProject, useServerConfigs, useThreadShells } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { mobileStartInput } from "./actions";
import { Field, Rows, WorkSheet } from "./shared";
import {
  useWorkItem,
  useWorkSupport,
  useWorkWritable,
  workCommands,
  type WorkItemParams,
} from "./state";
import { useOpenWorkThread } from "./useOpenWorkThread";

const MODES: ReadonlyArray<{ value: WorkThreadMode; label: string | Msg; help: string }> = [
  {
    value: "implement",
    label: msg({ context: "work thread mode" })`Implement`,
    help: msg("Do the work and open one pull request."),
  },
  {
    value: "plan",
    label: msg({ context: "work thread mode" })`Plan`,
    help: msg("Write a plan, then stop and ask."),
  },
  {
    value: "scope",
    label: msg({ context: "work thread mode" })`Scope`,
    help: msg("Investigate and reply with a plan; no file changes."),
  },
  {
    value: "breakdown",
    label: msg({ context: "work thread mode" })`Break down`,
    help: msg("Propose child items to review; nothing is created until you choose."),
  },
];

const NO_PROVIDERS: ReadonlyArray<ServerProvider> = [];

/**
 * Another way to start the item, which a feature adds to the sheet's body below the thread path,
 * with its own heading and explanation. The app's Stack passes it in, so Work never imports the
 * feature. `run` runs it under the sheet's pending state: null closes the sheet, a text keeps it
 * open showing that text.
 */
export type WorkStartAction = ComponentType<{
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly item: Pick<WorkItemSummary, "ref" | "kind" | "key" | "title">;
  readonly disabled: boolean;
  readonly run: (action: () => Promise<string | null>) => Promise<void>;
}>;

/**
 * Starts work on a Work item, the one way in: a thread (how it works, where, and anything extra to
 * tell it), or whatever path the start action adds below it.
 */
export function WorkStartSheet({
  route,
  startAction: StartAction,
}: StaticScreenProps<WorkItemParams> & { readonly startAction?: WorkStartAction | undefined }) {
  const { environmentId, projectId } = route.params;
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const openThread = useOpenWorkThread();
  const { item, query } = useWorkItem(route.params);
  const start = useAtomCommand(workCommands.startThread);
  const permitted = useWorkWritable(environmentId, workCommands.startThread, "threads.start");
  const project = useProject({ environmentId, projectId });
  const serverConfigs = useServerConfigs();
  const shells = useThreadShells();
  const sharedCheckouts = usesSharedCheckouts(project ?? undefined);
  const settings = serverConfigs.get(environmentId)?.settings;
  const resolved =
    settings === undefined || project === null
      ? undefined
      : resolveProjectSettings(settings, project.id, project).settings;
  const defaultWorkspace =
    resolved === undefined
      ? ("root" as const)
      : defaultWorkWorkspace({
          defaultThreadEnvMode: resolved.defaultThreadEnvMode,
          sharedCheckouts,
        });
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? NO_PROVIDERS;
  const [model, setModel] = useState<ModelSelection | null>(null);
  // The server refused for want of a model this device's settings did not show as missing.
  const [modelRefused, setModelRefused] = useState(false);
  // No model is chosen for the thread anywhere, so the sheet asks instead of the server guessing.
  const startProject =
    resolved === undefined || project == null
      ? undefined
      : { projectId: project.id, settings: resolved };
  const needsModel = workStartNeedsModel(
    startProject === undefined ? undefined : workStartProjectDefault(startProject),
    startProject !== undefined,
    modelRefused,
  );
  const modelChoices = needsModel ? workStartModelChoices(providers, startProject) : [];
  const modelChoice = workStartModelChoice(modelChoices, model);
  // A server that does not know Break down is not offered it.
  const breakdownOffered =
    useWorkSupport().get(environmentId)?.features.has("threads.breakdown") === true;
  const modes = MODES.filter((entry) => entry.value !== "breakdown" || breakdownOffered);
  const [chosenMode, setMode] = useState<WorkThreadMode>("implement");
  const mode = modes.some((entry) => entry.value === chosenMode) ? chosenMode : "implement";
  // A Break down thread changes no file, so it always works in the project checkout.
  const offersWorkspace = mode !== "breakdown";
  const [workspaceChoice, setWorkspaceChoice] = useState<"root" | "worktree" | null>(null);
  const workspace =
    sharedCheckouts || !offersWorkspace ? "root" : (workspaceChoice ?? defaultWorkspace);
  const [prompt, setPrompt] = useState("");
  // Which start is running; either one holds every control so nothing starts twice.
  const [running, setRunning] = useState<"thread" | "action" | null>(null);
  const pending = running !== null;
  const [error, setError] = useState<string | null>(null);

  if (item === null) {
    return (
      <WorkSheet title={gt({ context: "title of the sheet that starts work on an item" })`Start`}>
        {query.error === null ? (
          <View className="items-center py-8">
            <AppActivityIndicator colorClassName="accent-icon" />
          </View>
        ) : (
          <ErrorBanner message={gt`Couldn't load this item: ${{ error: query.error }}`} />
        )}
      </WorkSheet>
    );
  }

  const openLink = item.links.find((link) => {
    const state = runStateOf(
      shells.find((shell) => shell.environmentId === environmentId && shell.id === link.threadId),
    );
    return state === "working" || state === "needs-input" || state === "idle";
  });

  const submit = async () => {
    setRunning("thread");
    setError(null);
    const result = await start({
      environmentId,
      input: mobileStartInput({
        ref: item.ref,
        mode,
        workspace,
        prompt,
        force: openLink !== undefined,
        modelSelection: needsModel ? model : null,
      }),
    });
    const outcome = workWriteOutcome(result);
    setRunning(null);
    if (result._tag === "Failure" && workStartModelMissing(result.cause)) {
      setModelRefused(true);
    } else if (outcome._tag === "success") {
      navigation.goBack();
      openThread(environmentId, outcome.value.threadId);
    } else if (outcome._tag === "stale") {
      setError(
        gt`${{ key: item.key }} changed since it was loaded. It has been reloaded; try again.`,
      );
      query.refresh();
    } else {
      setError(outcome._tag === "failed" ? outcome.message : gt`The thread could not be started.`);
    }
  };

  const runAction = async (action: () => Promise<string | null>) => {
    setRunning("action");
    setError(null);
    const failure = await action();
    setRunning(null);
    if (failure === null) navigation.goBack();
    else setError(failure);
  };

  return (
    <WorkSheet
      title={gt({ context: "title of the sheet that starts work on an item" })`Start`}
      subtitle={`${item.key} · ${item.title}`}
      busy={pending}
      footer={
        <View className="gap-2">
          <Button
            fullWidth
            tone="contrast"
            label={
              running === "thread"
                ? gt`Starting…`
                : openLink
                  ? gt`Start another thread`
                  : gt`Start thread`
            }
            loading={running === "thread"}
            disabled={pending || !permitted || (needsModel && model === null)}
            onPress={() => void submit()}
          />
        </View>
      }
    >
      {openLink ? (
        <Notice
          message={gt`A thread for this item is still open. Starting another runs a second attempt beside it.`}
        />
      ) : null}
      <ListSection title={m(WORK_START_THREAD_TEXT.title)} footer={m(WORK_START_THREAD_TEXT.body)}>
        <Rows>
          {modes.map((entry) => (
            <ListChoiceRow
              key={entry.value}
              label={m(entry.label)}
              description={m(entry.help)}
              selected={entry.value === mode}
              onPress={() => setMode(entry.value)}
            />
          ))}
        </Rows>
      </ListSection>
      {offersWorkspace ? (
        <ListSection title={gt`Where it works`}>
          <Rows>
            <ListChoiceRow
              label={gt`Project checkout`}
              description={
                sharedCheckouts
                  ? gt`This project's repositories use their shared checkouts.`
                  : gt`Works in the project's main checkout.`
              }
              selected={workspace === "root"}
              onPress={() => setWorkspaceChoice("root")}
            />
            <ListChoiceRow
              label={gt`New worktree`}
              description={
                sharedCheckouts
                  ? gt`Not available for projects with several repositories.`
                  : gt`Works on branch ${{ branch: workBranchPreview(item) }}.`
              }
              selected={workspace === "worktree"}
              disabled={sharedCheckouts}
              onPress={() => setWorkspaceChoice("worktree")}
            />
          </Rows>
        </ListSection>
      ) : null}
      <Field label={gt`Extra instructions`} hint={gt`Optional. Added after the item's own text.`}>
        <AppTextInput
          accessibilityLabel={gt`Extra instructions`}
          className="min-h-24"
          multiline
          textAlignVertical="top"
          value={prompt}
          onChangeText={setPrompt}
        />
      </Field>
      {needsModel ? (
        <ListSection
          title={gt({ context: "the AI model a thread runs on" })`Model`}
          footer={m(WORK_START_MODEL_TEXT.help)}
        >
          <Menu
            title={gt({ context: "the AI model a thread runs on" })`Model`}
            actions={modelChoices.map((choice) => ({
              id: choice.value,
              title: choice.label,
              state: choice.value === modelChoice?.value ? ("on" as const) : ("off" as const),
            }))}
            onPressAction={({ nativeEvent }) => {
              const choice = modelChoices.find((entry) => entry.value === nativeEvent.event);
              if (choice !== undefined) setModel(choice.selection);
            }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={m(WORK_START_MODEL_TEXT.label)}
              accessibilityHint={gt`Opens the choices`}
              className="active:bg-row-hover"
            >
              <ListRowLayout
                label={modelChoice?.label ?? m(WORK_START_MODEL_TEXT.placeholder)}
                accessory={
                  <SymbolView name="chevron.down" size={16} tintColorClassName="accent-chevron" />
                }
              />
            </Pressable>
          </Menu>
        </ListSection>
      ) : null}
      {!permitted ? (
        <Notice
          message={gt`This connection cannot start threads on this environment right now. Reconnect, or pair this device again with permission to start threads.`}
        />
      ) : null}
      {error ? <ErrorBanner message={error} /> : null}
      {StartAction ? (
        <StartAction
          environmentId={environmentId}
          projectId={projectId}
          item={item}
          disabled={pending}
          run={runAction}
        />
      ) : null}
    </WorkSheet>
  );
}

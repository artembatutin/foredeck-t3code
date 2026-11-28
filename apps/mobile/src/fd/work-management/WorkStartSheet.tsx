import { usesSharedCheckouts } from "@t3tools/client-runtime/fd/multirepo";
import {
  defaultWorkWorkspace,
  runStateOf,
  WORK_START_THREAD_TEXT,
  workBranchPreview,
  workWriteOutcome,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import type { WorkItemSummary, WorkThreadMode } from "@t3tools/contracts/fd/work-management";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { type StaticScreenProps, useNavigation } from "@react-navigation/native";
import { msg, useGT, useMessages } from "gt-react-native";
import { type ComponentType, useState } from "react";
import { View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListSection } from "../../components/ui/ListSection";
import { Notice } from "../../components/ui/Notice";
import { useProject, useServerConfigs, useThreadShells } from "../../state/entities";
import { useAtomCommand } from "../../state/use-atom-command";
import { mobileStartInput } from "./actions";
import { Field, Rows, WorkSheet } from "./shared";
import { useWorkItem, useWorkWritable, workCommands, type WorkItemParams } from "./state";
import { useOpenWorkThread } from "./useOpenWorkThread";

const MODES: ReadonlyArray<{ value: WorkThreadMode; label: string; help: string }> = [
  {
    value: "implement",
    label: msg("Implement", { $context: "work thread mode" }),
    help: msg("Do the work and open one pull request."),
  },
  {
    value: "plan",
    label: msg("Plan", { $context: "work thread mode" }),
    help: msg("Write a plan, then stop and ask."),
  },
  {
    value: "scope",
    label: msg("Scope", { $context: "work thread mode" }),
    help: msg("Investigate and reply with a plan; no file changes."),
  },
];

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
  const defaultWorkspace =
    settings === undefined || project === null
      ? ("root" as const)
      : defaultWorkWorkspace({
          defaultThreadEnvMode: resolveProjectSettings(settings, project.id, project).settings
            .defaultThreadEnvMode,
          sharedCheckouts,
        });
  const [mode, setMode] = useState<WorkThreadMode>("implement");
  const [workspaceChoice, setWorkspaceChoice] = useState<"root" | "worktree" | null>(null);
  const workspace = sharedCheckouts ? "root" : (workspaceChoice ?? defaultWorkspace);
  const [prompt, setPrompt] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (item === null) {
    return (
      <WorkSheet
        title={gt("Start", { $context: "title of the sheet that starts work on an item" })}
      >
        {query.error === null ? (
          <View className="items-center py-8">
            <AppActivityIndicator colorClassName="accent-icon" />
          </View>
        ) : (
          <ErrorBanner message={gt("Couldn't load this item: {error}", { error: query.error })} />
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
    setPending(true);
    setError(null);
    const outcome = workWriteOutcome(
      await start({
        environmentId,
        input: mobileStartInput({
          ref: item.ref,
          mode,
          workspace,
          prompt,
          force: openLink !== undefined,
        }),
      }),
    );
    setPending(false);
    if (outcome._tag === "success") {
      navigation.goBack();
      openThread(environmentId, outcome.value.threadId);
    } else if (outcome._tag === "stale") {
      setError(
        gt("{key} changed since it was loaded. It has been reloaded; try again.", {
          key: item.key,
        }),
      );
      query.refresh();
    } else {
      setError(
        outcome._tag === "failed" ? outcome.message : gt("The thread could not be started."),
      );
    }
  };

  const runAction = async (action: () => Promise<string | null>) => {
    setPending(true);
    setError(null);
    const failure = await action();
    setPending(false);
    if (failure === null) navigation.goBack();
    else setError(failure);
  };

  return (
    <WorkSheet
      title={gt("Start", { $context: "title of the sheet that starts work on an item" })}
      subtitle={`${item.key} · ${item.title}`}
      busy={pending}
      footer={
        <View className="gap-2">
          <Button
            fullWidth
            tone="contrast"
            label={
              pending ? gt("Starting…") : openLink ? gt("Start another thread") : gt("Start thread")
            }
            loading={pending}
            disabled={!permitted}
            onPress={() => void submit()}
          />
        </View>
      }
    >
      {openLink ? (
        <Notice
          message={gt(
            "A thread for this item is still open. Starting another runs a second attempt beside it.",
          )}
        />
      ) : null}
      <ListSection title={m(WORK_START_THREAD_TEXT.title)} footer={m(WORK_START_THREAD_TEXT.body)}>
        <Rows>
          {MODES.map((entry) => (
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
      <ListSection title={gt("Where it works")}>
        <Rows>
          <ListChoiceRow
            label={gt("Project checkout")}
            description={
              sharedCheckouts
                ? gt("This project's repositories use their shared checkouts.")
                : gt("Works in the project's main checkout.")
            }
            selected={workspace === "root"}
            onPress={() => setWorkspaceChoice("root")}
          />
          <ListChoiceRow
            label={gt("New worktree")}
            description={
              sharedCheckouts
                ? gt("Not available for projects with several repositories.")
                : gt("Works on branch {branch}.", { branch: workBranchPreview(item) })
            }
            selected={workspace === "worktree"}
            disabled={sharedCheckouts}
            onPress={() => setWorkspaceChoice("worktree")}
          />
        </Rows>
      </ListSection>
      <Field
        label={gt("Extra instructions")}
        hint={gt("Optional. Added after the item's own text.")}
      >
        <AppTextInput
          accessibilityLabel={gt("Extra instructions")}
          className="min-h-24"
          multiline
          textAlignVertical="top"
          value={prompt}
          onChangeText={setPrompt}
        />
      </Field>
      {!permitted ? (
        <Notice
          message={gt(
            "This connection cannot start threads on this environment right now. Reconnect, or pair this device again with permission to start threads.",
          )}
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

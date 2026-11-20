import {
  addFactoryPlanCriterion,
  addFactoryTestPlanEntry,
  discardFactoryPlanEdits,
  editFactoryPlanCriterion,
  editFactoryPlanTask,
  editFactoryTestPlanEntry,
  factoryPlanConfirmed,
  type FactoryPlanDecision,
  factoryPlanDraft,
  type FactoryPlanDraft,
  factoryPlanDraftState,
  type FactoryPlanGate as FactoryPlanGateModel,
  type FactoryPlanTaskDraft,
  type FactoryPlanTaskErrors,
  moveFactoryPlanTask,
  reapplyFactoryPlanEdits,
  removeFactoryPlanCriterion,
  removeFactoryPlanTask,
  removeFactoryTestPlanEntry,
} from "@t3tools/client-runtime/fd/factory";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type { FactoryDelivery, FactoryTaskId } from "@t3tools/contracts/fd/factory";
import { T, useGT, useMessages, Var } from "gt-react-native";
import { useLayoutEffect, useRef, useState } from "react";
import { Alert, View } from "react-native";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { StatusPill } from "../../components/StatusPill";
import { useAtomCommand } from "../../state/use-atom-command";
import { Control, SectionTitle } from "./Control";
import {
  changeMobilePlanEdit,
  followMobilePlanEdit,
  mobilePlanEdit,
  mobilePlanSave,
  mobilePlanTaskErrors,
  refuseMobilePlanEdit,
  settleMobilePlanSave,
} from "./planEdit";
import { mobilePlanActions, mobilePlanDecisionTarget, mobileReplanRequest } from "./planGate";
import { factoryEnvironment } from "./state";

type Pending = "save" | FactoryPlanDecision | "replan";

/** Edits one draft: each control passes the change it makes to the draft as it then stands. */
type EditDraft = (change: (draft: FactoryPlanDraft) => FactoryPlanDraft) => void;

// The plan stacks many fields, so they sit a little shorter than a form's.
const INPUT_CLASS = "min-h-11 py-2.5";

/**
 * The plan gate's editable draft. Nothing applies locally: the view changes when the change epoch
 * refetches the delivery, and a server change during an edit is flagged to keep or drop the edits.
 * The parent keys it by destination, so a draft or note never outlives its delivery.
 */
export function FactoryPlanGate({
  gate,
  itemKey,
}: {
  readonly gate: FactoryPlanGateModel;
  readonly itemKey: string;
}) {
  const gt = useGT();
  const messages = useMessages();
  const updatePlan = useAtomCommand(factoryEnvironment.updatePlan);
  const approvePlan = useAtomCommand(factoryEnvironment.approvePlan);
  const rejectPlan = useAtomCommand(factoryEnvironment.rejectPlan);
  const replan = useAtomCommand(factoryEnvironment.replan);
  const [held, setHeld] = useState(() => mobilePlanEdit(gate));
  const [pending, setPending] = useState<Pending | null>(null);
  // The replan note being written; null while replan is closed.
  const [note, setNote] = useState<string | null>(null);
  const following = followMobilePlanEdit(held, gate);
  if (following !== held) setHeld(following);
  const draft = following.draft;
  // An alert's press reads the gate and draft as they are then, not as they were when it opened.
  const latest = useRef<{ gate: FactoryPlanGateModel; draft: FactoryPlanDraft } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the committed gate and draft to an open native Alert's press, and clears them on unmount so a late press does nothing
  useLayoutEffect(() => {
    latest.current = { gate, draft };
    return () => {
      latest.current = null;
    };
  });

  const { destination } = gate;
  const edit: EditDraft = (change) => setHeld((current) => changeMobilePlanEdit(current, change));

  /** Runs one plan command; a refusal shows on the fields it names and leaves the draft. */
  const run = async (
    action: Pending,
    execute: () => Promise<AtomCommandResult<FactoryDelivery, unknown>>,
  ) => {
    setPending(action);
    setHeld((current) => ({ ...current, refusal: null }));
    const result = await execute();
    setPending(null);
    if (result._tag === "Failure") {
      setHeld((current) => refuseMobilePlanEdit(current, destination, result));
    }
    return result._tag === "Success";
  };

  const state = factoryPlanDraftState(draft);
  const save = mobilePlanSave(gate, draft);
  const submit = async () => {
    if (save._tag !== "Save") return;
    const sentOver = gate.plan;
    if (await run("save", () => updatePlan(save.request))) {
      setHeld((current) => settleMobilePlanSave(current, destination, sentOver, save.plan));
    }
  };

  const confirm = (decision: FactoryPlanDecision) => {
    const openedFor = factoryPlanConfirmed(gate);
    const count = openedFor.plan.tasks.length;
    const press = () => {
      const now = latest.current;
      if (now === null) return;
      const request = mobilePlanDecisionTarget(now.gate, now.draft, decision, openedFor);
      if (request === null) return;
      void run(decision, () => (decision === "approve" ? approvePlan : rejectPlan)(request));
    };
    if (decision === "approve") {
      Alert.alert(
        gt("Approve the plan of {item}?", { item: itemKey }),
        gt(
          "Factory creates {count, plural, =1 {a child item} other {{count} child items}} in the item's Work source, each blocked by the one before, and delivers them one at a time in this order on the item's branch. The plan cannot be changed after this.",
          { count },
        ),
        [
          { text: gt("Keep waiting"), style: "cancel" },
          { text: gt("Approve plan"), onPress: press },
        ],
      );
    } else {
      Alert.alert(
        gt("Reject the plan of {item}?", { item: itemKey }),
        gt(
          "The delivery ends cancelled and no child items are created. Its branch, worktree and commits stay; delivering the item again starts on a new branch.",
        ),
        [
          { text: gt("Keep waiting"), style: "cancel" },
          { text: gt("Reject plan"), style: "destructive", onPress: press },
        ],
      );
    }
  };

  const writtenFor = destination.deliveryId;
  const replanning = note === null ? null : mobileReplanRequest(gate, writtenFor, note, messages);
  const sendReplan = async () => {
    if (note === null) return;
    const request = mobileReplanRequest(latest.current?.gate ?? null, writtenFor, note);
    if (request._tag !== "Send") return;
    if (await run("replan", () => replan(request.request))) setNote(null);
  };

  const { offered } = gate;
  const actions = mobilePlanActions(gate, draft);
  const { refusal } = following;
  const editable = offered.update && pending === null;
  const tasks = draft.tasks;
  return (
    <View
      className="gap-2"
      accessibilityLabel={gt("Plan", {
        $context: "heading for a delivery's ordered list of tasks",
      })}
    >
      <SectionTitle
        trailing={
          <Text className="text-xs text-foreground-muted">
            {gt(
              "{count, plural, one {{count} task, delivered in this order} other {{count} tasks, delivered in this order}}",
              { count: tasks.length },
            )}
          </Text>
        }
      >
        {gt("Plan", { $context: "heading for a delivery's ordered list of tasks" })}
      </SectionTitle>
      {draft.base.note !== undefined ? (
        <Text selectable className="text-xs text-foreground-muted">
          {draft.base.note}
        </Text>
      ) : null}
      {state === "changed" ? (
        <View className="gap-2 rounded-2xl bg-warning px-3.5 py-3">
          <Text className="text-sm font-t3-medium text-warning-foreground">
            <T>
              The plan changed while you were editing it. Keep your edits over the new plan, or use
              the new plan as it is.
            </T>
          </Text>
          <View className="flex-row flex-wrap gap-2">
            <Control
              label={gt("Keep my edits")}
              disabled={pending !== null}
              onPress={() => edit(reapplyFactoryPlanEdits)}
            />
            <Control
              label={gt("Use the new plan")}
              disabled={pending !== null}
              onPress={() => edit(discardFactoryPlanEdits)}
            />
          </View>
        </View>
      ) : null}
      {tasks.map((task, position) => (
        <PlanTask
          key={task.base.id}
          task={task}
          position={position}
          count={tasks.length}
          errors={mobilePlanTaskErrors(save, refusal, task.base.id)}
          refused={refusal?.tasks[task.base.id]}
          editable={editable}
          edit={edit}
        />
      ))}
      {save._tag === "Empty" ? <ErrorBanner message={save.message} /> : null}
      {refusal !== null ? <ErrorBanner message={refusal.message} /> : null}
      {offered.update || offered.approve || actions.reject || actions.replan ? (
        <View className="flex-row flex-wrap gap-2">
          {offered.update ? (
            <>
              <Control
                label={pending === "save" ? gt("Saving…") : gt("Save plan")}
                disabled={pending !== null || save._tag !== "Save"}
                onPress={() => void submit()}
              />
              <Control
                label={gt("Discard edits")}
                disabled={pending !== null || state !== "edited"}
                onPress={() => edit((current) => factoryPlanDraft(destination, current.base))}
              />
            </>
          ) : null}
          {offered.approve ? (
            <Control
              label={gt("Approve plan")}
              primary
              disabled={pending !== null || !actions.approve}
              onPress={() => confirm("approve")}
            />
          ) : null}
          {actions.replan ? (
            <Control
              label={gt("Replan")}
              disabled={pending !== null || note !== null}
              onPress={() => setNote("")}
            />
          ) : null}
          {actions.reject ? (
            <Control
              label={gt("Reject plan")}
              disabled={pending !== null}
              onPress={() => confirm("reject")}
            />
          ) : null}
        </View>
      ) : (
        <Text className="text-xs text-foreground-muted">
          <T>Acting on the plan needs a live connection allowed to run agents.</T>
        </Text>
      )}
      {offered.approve && !actions.approve ? (
        <Text className="text-xs text-foreground-muted">
          {state === "unedited"
            ? gt("Approve once the saved plan has loaded.")
            : gt("Save or discard your edits to approve.")}
        </Text>
      ) : null}
      {note !== null && replanning !== null && actions.replan ? (
        <View className="gap-2">
          <AppTextInput
            accessibilityLabel={gt("What the planner should change")}
            className="min-h-24"
            placeholder={gt("What should the planner change?")}
            multiline
            textAlignVertical="top"
            editable={pending === null}
            value={note}
            onChangeText={setNote}
          />
          {replanning._tag === "Invalid" && note.trim().length > 0 ? (
            <ErrorBanner message={replanning.message} />
          ) : null}
          <View className="flex-row flex-wrap gap-2">
            <Control
              label={pending === "replan" ? gt("Sending…") : gt("Send to planner")}
              primary
              disabled={pending !== null || replanning._tag !== "Send"}
              onPress={() => void sendReplan()}
            />
            <Control
              label={gt("Cancel")}
              disabled={pending !== null}
              onPress={() => setNote(null)}
            />
          </View>
        </View>
      ) : null}
    </View>
  );
}

/** A field's message, if any. */
function FieldError({ message }: { readonly message: string | undefined }) {
  return message !== undefined ? <Text className="text-xs text-destructive">{message}</Text> : null;
}

/**
 * One planned task. Its id, kind, risk and likely paths stay the planner's and show read-only;
 * the planner's text is shown as plain text, never as markup.
 */
function PlanTask({
  task,
  position,
  count,
  errors,
  refused,
  editable,
  edit,
}: {
  readonly task: FactoryPlanTaskDraft;
  readonly position: number;
  readonly count: number;
  readonly errors: FactoryPlanTaskErrors;
  readonly refused: string | undefined;
  readonly editable: boolean;
  readonly edit: EditDraft;
}) {
  const gt = useGT();
  const id = task.base.id;
  const number = position + 1;
  const criteria = task.acceptance.length;
  // Entries naming no criterion of the task; the draft never makes one, a server plan could.
  const unassigned = task.testPlan.flatMap((entry, index) =>
    entry.criterion >= 1 && entry.criterion <= criteria ? [] : [index],
  );
  return (
    <View className="gap-2 rounded-[24px] bg-grouped-card p-4 android:rounded-[28px]">
      <View className="flex-row flex-wrap items-center gap-2">
        <Text className="text-sm font-t3-semibold text-foreground">
          <T>
            Task <Var>{number}</Var>
          </T>
        </Text>
        <Text className="text-xs text-foreground-muted">{task.base.kind}</Text>
        {task.base.risk === "high" ? (
          <StatusPill
            label={gt("High risk")}
            size="compact"
            pillClassName="bg-warning"
            textClassName="text-warning-foreground"
          />
        ) : null}
      </View>
      {editable ? (
        <View className="flex-row flex-wrap gap-2">
          <Control
            label={gt("Move up")}
            disabled={position === 0}
            onPress={() => edit((draft) => moveFactoryPlanTask(draft, id, -1))}
          />
          <Control
            label={gt("Move down")}
            disabled={position === count - 1}
            onPress={() => edit((draft) => moveFactoryPlanTask(draft, id, 1))}
          />
          <Control
            label={gt("Remove task")}
            disabled={count === 1}
            onPress={() => edit((draft) => removeFactoryPlanTask(draft, id))}
          />
        </View>
      ) : null}
      <FieldError message={refused} />
      <AppTextInput
        accessibilityLabel={gt("Title of task {number}", { number })}
        className={INPUT_CLASS}
        editable={editable}
        value={task.title}
        onChangeText={(title) => edit((draft) => editFactoryPlanTask(draft, id, { title }))}
      />
      <FieldError message={errors.title} />
      <AppTextInput
        accessibilityLabel={gt("Summary of task {number}", { number })}
        className={INPUT_CLASS}
        multiline
        textAlignVertical="top"
        editable={editable}
        value={task.summary}
        onChangeText={(summary) => edit((draft) => editFactoryPlanTask(draft, id, { summary }))}
      />
      <FieldError message={errors.summary} />
      <Text className="pt-1 text-sm font-t3-medium text-foreground-muted">
        <T>Acceptance criteria and their tests</T>
      </Text>
      {task.acceptance.map((text, index) => {
        const criterion = index + 1;
        return (
          // Criteria are numbered by position, and test plan entries name them by it.
          // oxlint-disable-next-line react/no-array-index-key -- a criterion is its position
          <View key={index} className="gap-1">
            <Text className="px-1 text-xs font-t3-medium text-foreground">
              <T>
                Criterion <Var>{criterion}</Var>
              </T>
            </Text>
            <AppTextInput
              accessibilityLabel={gt("Criterion {criterion} of task {number}", {
                criterion,
                number,
              })}
              className={INPUT_CLASS}
              multiline
              textAlignVertical="top"
              editable={editable}
              value={text}
              onChangeText={(value) =>
                edit((draft) => editFactoryPlanCriterion(draft, id, criterion, value))
              }
            />
            <FieldError message={errors[`acceptance.${criterion}`]} />
            {task.testPlan.map((entry, entryIndex) =>
              entry.criterion === criterion ? (
                <TestPlanEntry
                  // oxlint-disable-next-line react/no-array-index-key -- entries are positional
                  key={entryIndex}
                  taskId={id}
                  index={entryIndex}
                  entry={entry}
                  errors={errors}
                  editable={editable}
                  edit={edit}
                />
              ) : null,
            )}
            <FieldError message={errors[`acceptance.${criterion}.testPlan`]} />
            {editable ? (
              <View className="flex-row flex-wrap gap-2">
                <Control
                  label={gt("Add a test")}
                  onPress={() => edit((draft) => addFactoryTestPlanEntry(draft, id, criterion))}
                />
                <Control
                  label={gt("Remove criterion")}
                  onPress={() => edit((draft) => removeFactoryPlanCriterion(draft, id, criterion))}
                />
              </View>
            ) : null}
          </View>
        );
      })}
      {unassigned.map((index) => (
        <TestPlanEntry
          key={`unassigned:${index}`}
          taskId={id}
          index={index}
          entry={task.testPlan[index]!}
          errors={errors}
          editable={editable}
          edit={edit}
        />
      ))}
      <FieldError message={errors.acceptance} />
      <FieldError message={errors.testPlan} />
      {editable ? (
        <View className="flex-row flex-wrap gap-2">
          <Control
            label={gt("Add a criterion")}
            onPress={() => edit((draft) => addFactoryPlanCriterion(draft, id))}
          />
        </View>
      ) : null}
      {task.base.likelyPaths.length > 0 ? (
        <Text selectable className="text-xs text-foreground-muted">
          <T>
            Likely paths: <Var>{task.base.likelyPaths.join(", ")}</Var>
          </T>
        </Text>
      ) : null}
    </View>
  );
}

/** A test plan entry: its check, and the paths of its evidence, each in its own field. */
function TestPlanEntry({
  taskId,
  index,
  entry,
  errors,
  editable,
  edit,
}: {
  readonly taskId: FactoryTaskId;
  readonly index: number;
  readonly entry: FactoryPlanTaskDraft["testPlan"][number];
  readonly errors: FactoryPlanTaskErrors;
  readonly editable: boolean;
  readonly edit: EditDraft;
}) {
  const gt = useGT();
  const setPaths = (paths: ReadonlyArray<string>) =>
    edit((draft) => editFactoryTestPlanEntry(draft, taskId, index, { paths }));
  return (
    <View className="gap-1 ps-3">
      <AppTextInput
        accessibilityLabel={gt("Test for criterion {criterion}", { criterion: entry.criterion })}
        className={INPUT_CLASS}
        placeholder={gt("How the criterion is checked")}
        multiline
        textAlignVertical="top"
        editable={editable}
        value={entry.check}
        onChangeText={(check) =>
          edit((draft) => editFactoryTestPlanEntry(draft, taskId, index, { check }))
        }
      />
      <FieldError message={errors[`testPlan.${index}.check`]} />
      <FieldError message={errors[`testPlan.${index}.criterion`]} />
      {entry.paths.map((path, at) => (
        // oxlint-disable-next-line react/no-array-index-key -- a path is its position
        <View key={at} className="flex-row items-center gap-2">
          <AppTextInput
            accessibilityLabel={gt("Evidence path {number}", { number: at + 1 })}
            className={`flex-1 ${INPUT_CLASS}`}
            autoCapitalize="none"
            autoCorrect={false}
            editable={editable}
            value={path}
            onChangeText={(value) =>
              setPaths(entry.paths.map((other, which) => (which === at ? value : other)))
            }
          />
          {editable ? (
            <Control
              label={gt("Remove")}
              onPress={() => setPaths(entry.paths.filter((_, which) => which !== at))}
            />
          ) : null}
        </View>
      ))}
      <FieldError message={errors[`testPlan.${index}.paths`]} />
      {editable ? (
        <View className="flex-row flex-wrap gap-2">
          <Control
            label={gt("Add an evidence path")}
            onPress={() => setPaths([...entry.paths, ""])}
          />
          <Control
            label={gt("Remove test")}
            onPress={() => edit((draft) => removeFactoryTestPlanEntry(draft, taskId, index))}
          />
        </View>
      ) : null}
    </View>
  );
}

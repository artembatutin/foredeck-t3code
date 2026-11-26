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
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { Alert, Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { IconButton } from "../../components/ui/IconButton";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListSection } from "../../components/ui/ListSection";
import { Menu } from "../../components/ui/Menu";
import { StatusPill } from "../../components/StatusPill";
import { useAtomCommand } from "../../state/use-atom-command";
import { SectionTitle } from "./Control";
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
            <Button
              size="compact"
              label={gt("Keep my edits")}
              disabled={pending !== null}
              onPress={() => edit(reapplyFactoryPlanEdits)}
            />
            <Button
              size="compact"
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
      {offered.approve && !actions.approve ? (
        <Text className="px-1 text-xs text-foreground-muted">
          {state === "unedited"
            ? gt("Approve once the saved plan has loaded.")
            : gt("Save or discard your edits to approve.")}
        </Text>
      ) : null}
      {offered.update || offered.approve || actions.reject || actions.replan ? (
        <View className="gap-3">
          {offered.approve && (state !== "edited" || !offered.update) ? (
            <Button
              fullWidth
              tone="primary"
              label={pending === "approve" ? gt("Approving…") : gt("Approve plan")}
              loading={pending === "approve"}
              disabled={pending !== null || !actions.approve}
              onPress={() => confirm("approve")}
            />
          ) : null}
          {offered.update && state === "edited" ? (
            <Button
              fullWidth
              tone="primary"
              label={pending === "save" ? gt("Saving…") : gt("Save plan")}
              loading={pending === "save"}
              disabled={pending !== null || save._tag !== "Save"}
              onPress={() => void submit()}
            />
          ) : null}
          {(offered.update && state === "edited") || actions.replan || actions.reject ? (
            <ListSection>
              {[
                ...(offered.update && state === "edited"
                  ? [
                      <ListActionRow
                        key="discard"
                        icon="arrow.uturn.backward"
                        label={gt("Discard edits")}
                        disabled={pending !== null}
                        onPress={() =>
                          edit((current) => factoryPlanDraft(destination, current.base))
                        }
                      />,
                    ]
                  : []),
                ...(actions.replan
                  ? [
                      <ListActionRow
                        key="replan"
                        icon="arrow.clockwise"
                        label={gt("Ask the planner to replan")}
                        disabled={pending !== null || note !== null}
                        onPress={() => setNote("")}
                      />,
                    ]
                  : []),
                ...(actions.reject
                  ? [
                      <ListActionRow
                        key="reject"
                        icon="xmark.circle.fill"
                        tone="danger"
                        label={gt("Reject plan")}
                        loading={pending === "reject"}
                        disabled={pending !== null}
                        onPress={() => confirm("reject")}
                      />,
                    ]
                  : []),
              ].map((row, index) => (
                <View
                  key={row.key}
                  className={index === 0 ? undefined : "border-t border-border-subtle"}
                >
                  {row}
                </View>
              ))}
            </ListSection>
          ) : null}
        </View>
      ) : (
        <Text className="px-1 text-xs text-foreground-muted">
          <T>Acting on the plan needs a live connection allowed to run agents.</T>
        </Text>
      )}
      {note !== null && replanning !== null && actions.replan ? (
        <View className="gap-2">
          <FieldLabel>
            <T>What should the planner change?</T>
          </FieldLabel>
          <AppTextInput
            accessibilityLabel={gt("What the planner should change")}
            className="min-h-24"
            autoFocus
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
            <Button
              size="compact"
              tone="primary"
              label={pending === "replan" ? gt("Sending…") : gt("Send to planner")}
              loading={pending === "replan"}
              disabled={pending !== null || replanning._tag !== "Send"}
              onPress={() => void sendReplan()}
            />
            <Button
              size="compact"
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
  return message !== undefined ? (
    <Text className="px-1 text-xs text-danger-foreground">{message}</Text>
  ) : null;
}

/** The visible name of the field below it. */
function FieldLabel({ children }: { readonly children: ReactNode }) {
  return <Text className="px-1 text-xs font-t3-medium text-foreground-muted">{children}</Text>;
}

/** The rarely used actions of one task, criterion or test, behind one button. */
function RowMenu({
  label,
  actions,
  onSelect,
}: {
  readonly label: string;
  readonly actions: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly disabled?: boolean;
    readonly destructive?: boolean;
  }>;
  readonly onSelect: (id: string) => void;
}) {
  return (
    <Menu
      title={label}
      actions={actions.map((action) => ({
        id: action.id,
        title: action.title,
        attributes: {
          disabled: action.disabled === true,
          destructive: action.destructive === true,
        },
      }))}
      onPressAction={({ nativeEvent }) => onSelect(nativeEvent.event)}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        className="size-11 items-center justify-center rounded-full active:bg-subtle"
      >
        <SymbolView name="ellipsis" size={18} tintColorClassName="accent-icon-muted" />
      </Pressable>
    </Menu>
  );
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
  const [opened, setOpened] = useState(false);
  // A task with something to fix is never folded away.
  const flagged = refused !== undefined || Object.keys(errors).length > 0;
  const open = opened || flagged;
  const header = (
    <View className="flex-row items-center gap-2">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt("Task {number}, {title}", { number, title: task.title })}
        accessibilityState={{ expanded: open }}
        accessibilityHint={open ? gt("Hides the task's details") : gt("Shows the task's details")}
        className="min-h-11 min-w-0 flex-1 flex-row items-center gap-2 active:opacity-70"
        onPress={() => setOpened(!open)}
      >
        <SymbolView
          name={open ? "chevron.down" : "chevron.right"}
          size={14}
          tintColorClassName="accent-chevron"
        />
        <View className="min-w-0 flex-1 gap-0.5">
          <Text className="text-base font-t3-medium text-foreground" numberOfLines={open ? 1 : 2}>
            {number}. {task.title.trim().length === 0 ? gt("Untitled task") : task.title}
          </Text>
          <Text className="text-xs text-foreground-muted" numberOfLines={1}>
            {task.base.kind} · {id} ·{" "}
            {gt("{count, plural, one {{count} criterion} other {{count} criteria}}", {
              count: criteria,
            })}
          </Text>
        </View>
      </Pressable>
      {task.base.risk === "high" ? (
        <StatusPill
          label={gt("High risk")}
          size="compact"
          pillClassName="bg-warning"
          textClassName="text-warning-foreground"
        />
      ) : null}
      {editable ? (
        <RowMenu
          label={gt("Actions for task {number}", { number })}
          actions={[
            { id: "up", title: gt("Move up"), disabled: position === 0 },
            { id: "down", title: gt("Move down"), disabled: position === count - 1 },
            {
              id: "remove",
              title: gt("Remove task"),
              disabled: count === 1,
              destructive: true,
            },
          ]}
          onSelect={(action) =>
            edit((draft) =>
              action === "remove"
                ? removeFactoryPlanTask(draft, id)
                : moveFactoryPlanTask(draft, id, action === "up" ? -1 : 1),
            )
          }
        />
      ) : null}
    </View>
  );
  if (!open) {
    return (
      <View className="rounded-[24px] bg-grouped-card px-4 py-2 android:rounded-[28px]">
        {header}
      </View>
    );
  }
  return (
    <View className="gap-2 rounded-[24px] bg-grouped-card px-4 pt-2 pb-4 android:rounded-[28px]">
      {header}
      <FieldError message={refused} />
      <FieldLabel>{gt("Title", { $context: "label of a planned task's title field" })}</FieldLabel>
      <AppTextInput
        accessibilityLabel={gt("Title of task {number}", { number })}
        className={INPUT_CLASS}
        editable={editable}
        value={task.title}
        onChangeText={(title) => edit((draft) => editFactoryPlanTask(draft, id, { title }))}
      />
      <FieldError message={errors.title} />
      <FieldLabel>
        {gt("Summary", { $context: "label of a planned task's summary field" })}
      </FieldLabel>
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
            <View className="flex-row items-center">
              <Text className="flex-1 px-1 text-xs font-t3-medium text-foreground">
                <T>
                  Criterion <Var>{criterion}</Var>
                </T>
              </Text>
              {editable ? (
                <RowMenu
                  label={gt("Actions for criterion {criterion} of task {number}", {
                    criterion,
                    number,
                  })}
                  actions={[
                    { id: "test", title: gt("Add a test") },
                    { id: "remove", title: gt("Remove criterion"), destructive: true },
                  ]}
                  onSelect={(action) =>
                    edit((draft) =>
                      action === "test"
                        ? addFactoryTestPlanEntry(draft, id, criterion)
                        : removeFactoryPlanCriterion(draft, id, criterion),
                    )
                  }
                />
              ) : null}
            </View>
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
        <Button
          size="compact"
          icon="plus"
          label={gt("Add a criterion")}
          onPress={() => edit((draft) => addFactoryPlanCriterion(draft, id))}
        />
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
      <View className="flex-row items-center">
        <View className="flex-1">
          <FieldLabel>{gt("Test", { $context: "noun, how a criterion is checked" })}</FieldLabel>
        </View>
        {editable ? (
          <RowMenu
            label={gt("Actions for the test of criterion {criterion}", {
              criterion: entry.criterion,
            })}
            actions={[
              { id: "path", title: gt("Add an evidence path") },
              { id: "remove", title: gt("Remove test"), destructive: true },
            ]}
            onSelect={(action) =>
              action === "path"
                ? setPaths([...entry.paths, ""])
                : edit((draft) => removeFactoryTestPlanEntry(draft, taskId, index))
            }
          />
        ) : null}
      </View>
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
      {entry.paths.length > 0 ? (
        <FieldLabel>
          <T>Evidence paths</T>
        </FieldLabel>
      ) : null}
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
            <IconButton
              accessibilityLabel={gt("Remove evidence path {number}", { number: at + 1 })}
              icon="xmark"
              onPress={() => setPaths(entry.paths.filter((_, which) => which !== at))}
            />
          ) : null}
        </View>
      ))}
      <FieldError message={errors[`testPlan.${index}.paths`]} />
    </View>
  );
}

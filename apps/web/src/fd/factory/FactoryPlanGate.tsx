import {
  addFactoryPlanCriterion,
  addFactoryTestPlanEntry,
  discardFactoryPlanEdits,
  editFactoryPlanCriterion,
  editFactoryPlanTask,
  editFactoryTestPlanEntry,
  type FactoryPlanConfirmed,
  factoryPlanConfirmed,
  type FactoryPlanDecision,
  factoryPlanDecision,
  factoryPlanDraft,
  type FactoryPlanDraft,
  factoryPlanDraftState,
  type FactoryPlanGate as FactoryPlanGateModel,
  factoryPlanGateActions,
  type FactoryPlanRefusal,
  factoryPlanRefusal,
  factoryPlanRejectText,
  factoryPlanSave,
  type FactoryPlanTaskDraft,
  factoryPlanTaskErrors,
  type FactoryPlanTaskErrors,
  factoryReplanRequest,
  followFactoryPlan,
  moveFactoryPlanTask,
  reapplyFactoryPlanEdits,
  removeFactoryPlanCriterion,
  removeFactoryPlanTask,
  removeFactoryTestPlanEntry,
  settleFactoryPlanSave,
} from "@t3tools/client-runtime/fd/factory";
import type { FactoryTaskId } from "@t3tools/contracts/fd/factory";
import { T, useGT, useMessages, Var, plural, part } from "gt-react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CircleAlertIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../../components/ui/alert-dialog";
import { Alert, AlertAction, AlertDescription } from "../../components/ui/alert";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Textarea } from "../../components/ui/textarea";
import { useAtomCommand } from "../../state/use-atom-command";
import { FdCard } from "../list-rows";
import { WorkPanelSection } from "../work-management";
import { factoryErrorText } from "./deliver";
import { factoryEnvironment } from "./state";

type Pending = "save" | FactoryPlanDecision | "replan";

/** Edits one draft: each control passes the change it makes to the draft as it then stands. */
type EditDraft = (change: (draft: FactoryPlanDraft) => FactoryPlanDraft) => void;

/**
 * The plan a delivery waits on at the plan gate, edited in a draft pinned to that delivery. Nothing
 * applies locally: the view follows the refetched delivery, and a server-side change mid-edit is
 * flagged so the owner keeps or drops their edits. Keyed by destination, so no draft outlives it.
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
  // The server plan last seen and the draft following it, kept together so a save completing
  // later settles against the plan seen by then, not the one its request was sent over.
  const [held, setHeld] = useState(() => ({
    followed: gate.plan,
    draft: followFactoryPlan(null, gate),
  }));
  const [refusal, setRefusal] = useState<FactoryPlanRefusal | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  // The decision an open confirmation asks for, and the delivery and plan it was opened for.
  const [confirming, setConfirming] = useState<
    (FactoryPlanConfirmed & { readonly decision: FactoryPlanDecision }) | null
  >(null);
  // The replan note being written; null while replan is closed.
  const [note, setNote] = useState<string | null>(null);
  if (gate.plan !== held.followed) {
    setHeld({ followed: gate.plan, draft: followFactoryPlan(held.draft, gate) });
    setRefusal(null);
  }

  const draft = held.draft;
  const state = factoryPlanDraftState(draft);
  const save = factoryPlanSave(gate, draft);
  const actions = factoryPlanGateActions(gate, draft);
  // Adjusted during render: a confirmation closes once it could no longer send for the delivery
  // and plan it was opened for.
  if (
    confirming !== null &&
    factoryPlanDecision(gate, draft, confirming.decision, confirming)._tag !== "Send"
  ) {
    setConfirming(null);
  }
  const replanning = note === null ? null : factoryReplanRequest(gate, note, messages);
  const editable = gate.offered.update && pending === null;
  const ownErrors = save._tag === "Invalid" ? save.errors : {};
  const edit: EditDraft = (change) =>
    setHeld((current) => ({ ...current, draft: change(current.draft) }));

  const submit = async () => {
    if (save._tag !== "Save") return;
    const sentOver = gate.plan;
    const { destination } = gate;
    setPending("save");
    setRefusal(null);
    const result = await updatePlan(save.request);
    setPending(null);
    if (result._tag === "Failure")
      setRefusal(factoryPlanRefusal(result.cause, factoryErrorText(result.cause), messages));
    else {
      setHeld((current) => ({
        ...current,
        draft: settleFactoryPlanSave({ destination, plan: current.followed }, sentOver, save.plan),
      }));
    }
  };
  const decide = async (decision: FactoryPlanDecision, confirmed: FactoryPlanConfirmed) => {
    setConfirming(null);
    const outcome = factoryPlanDecision(gate, draft, decision, confirmed);
    if (outcome._tag !== "Send") return;
    setPending(decision);
    setRefusal(null);
    const result = await (decision === "approve" ? approvePlan : rejectPlan)(outcome.request);
    setPending(null);
    if (result._tag === "Failure")
      setRefusal(factoryPlanRefusal(result.cause, factoryErrorText(result.cause), messages));
  };
  const ask = (decision: FactoryPlanDecision) => {
    if (factoryPlanDecision(gate, draft, decision, null)._tag === "Confirm") {
      setConfirming({ decision, ...factoryPlanConfirmed(gate) });
    }
  };
  const sendReplan = async () => {
    if (replanning?._tag !== "Send") return;
    setPending("replan");
    setRefusal(null);
    const result = await replan(replanning.request);
    setPending(null);
    if (result._tag === "Failure")
      setRefusal(factoryPlanRefusal(result.cause, factoryErrorText(result.cause), messages));
    else setNote(null);
  };

  const offered = gate.offered;
  const tasks = draft.tasks;
  return (
    <FdCard>
      <WorkPanelSection
        title={<T context="noun, a delivery's plan">Plan</T>}
        label={gt({ context: "noun, a delivery's plan" })`Plan`}
        status={
          <span className="text-muted-foreground text-xs">
            {gt`${plural({ count: tasks.length }, { one: part`${{ count: tasks.length }} task, delivered in this order`, other: part`${{ count: tasks.length }} tasks, delivered in this order` })}`}
          </span>
        }
      >
        {draft.base.note !== undefined ? (
          <p className="whitespace-pre-wrap break-words text-muted-foreground text-xs">
            {draft.base.note}
          </p>
        ) : null}
        {state === "changed" ? (
          <Alert variant="warning">
            <TriangleAlertIcon />
            <AlertDescription>
              <T>
                The plan changed while you were editing it. Keep your edits over the new plan, or
                use the new plan as it is.
              </T>
            </AlertDescription>
            <AlertAction>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="xs"
                  variant="outline"
                  disabled={pending !== null}
                  onClick={() => edit(reapplyFactoryPlanEdits)}
                >
                  <T>Keep my edits</T>
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={pending !== null}
                  onClick={() => edit(discardFactoryPlanEdits)}
                >
                  <T>Use the new plan</T>
                </Button>
              </div>
            </AlertAction>
          </Alert>
        ) : null}
        {refusal !== null ? (
          <Alert variant="error">
            <CircleAlertIcon />
            <AlertDescription>{refusal.message}</AlertDescription>
          </Alert>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          {offered.approve ? (
            <Button
              size="xs"
              disabled={pending !== null || !actions.approve}
              onClick={() => ask("approve")}
            >
              <T>Approve plan</T>
            </Button>
          ) : null}
          {offered.update ? (
            <>
              <Button
                size="xs"
                // Approving is the gate's decision; saving edits is the step before it.
                variant={offered.approve ? "outline" : "default"}
                disabled={pending !== null || save._tag !== "Save"}
                onClick={() => void submit()}
              >
                {pending === "save" ? gt`Saving…` : gt`Save plan`}
              </Button>
              <Button
                size="xs"
                variant="ghost"
                disabled={pending !== null || state !== "edited"}
                onClick={() => edit((current) => factoryPlanDraft(gate.destination, current.base))}
              >
                <T>Discard edits</T>
              </Button>
            </>
          ) : null}
          {actions.replan ? (
            <Button
              size="xs"
              variant="outline"
              disabled={pending !== null || note !== null}
              onClick={() => setNote("")}
            >
              <T>Replan</T>
            </Button>
          ) : null}
          {actions.reject ? (
            <Button
              size="xs"
              variant="ghost"
              disabled={pending !== null}
              onClick={() => ask("reject")}
            >
              <T>Reject plan</T>
            </Button>
          ) : null}
        </div>
        {offered.approve && !actions.approve ? (
          <p className="text-muted-foreground text-xs">
            {state === "unedited"
              ? gt`Approve once the saved plan has loaded.`
              : gt`Save or discard your edits to approve.`}
          </p>
        ) : null}
        {!offered.update && !offered.approve && !offered.reject && !offered.replan ? (
          <p className="text-muted-foreground text-xs">
            <T>Acting on the plan needs a live connection allowed to run agents.</T>
          </p>
        ) : null}
        {note !== null && replanning !== null ? (
          <div className="space-y-1">
            <Textarea
              size="sm"
              aria-label={gt`What the planner should change`}
              placeholder={gt`What should the planner change?`}
              disabled={pending !== null}
              value={note}
              onChange={(event) => setNote(event.target.value)}
            />
            {replanning._tag === "Invalid" && note.trim().length > 0 ? (
              <p className="text-destructive text-xs">{replanning.message}</p>
            ) : null}
            <div className="flex gap-2">
              <Button
                size="xs"
                disabled={pending !== null || replanning._tag !== "Send"}
                onClick={() => void sendReplan()}
              >
                {pending === "replan" ? gt`Sending…` : gt`Send to planner`}
              </Button>
              <Button
                size="xs"
                variant="outline"
                disabled={pending !== null}
                onClick={() => setNote(null)}
              >
                <T>Cancel</T>
              </Button>
            </div>
          </div>
        ) : null}
        <ol className="space-y-2" aria-label={gt`Planned tasks`}>
          {tasks.map((task, position) => (
            <PlanTask
              key={task.base.id}
              task={task}
              position={position}
              count={tasks.length}
              errors={factoryPlanTaskErrors(ownErrors, refusal, task.base.id)}
              refused={refusal?.tasks[task.base.id]}
              disabled={!editable}
              edit={edit}
            />
          ))}
        </ol>
        <AlertDialog
          open={confirming !== null}
          onOpenChange={(open) => {
            if (!open) setConfirming(null);
          }}
        >
          <AlertDialogPopup>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {confirming?.decision === "reject" ? (
                  <T>
                    Reject the plan of <Var>{itemKey}</Var>?
                  </T>
                ) : (
                  <T>
                    Approve the plan of <Var>{itemKey}</Var>?
                  </T>
                )}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {confirming?.decision === "reject"
                  ? factoryPlanRejectText(messages)
                  : gt`${plural({ count: tasks.length }, { "=1": "Factory creates a child item in the item's Work source, each blocked by the one before, and delivers them one at a time in this order on the item's branch. The plan cannot be changed after this.", other: part`Factory creates ${{ count: tasks.length }} child items in the item's Work source, each blocked by the one before, and delivers them one at a time in this order on the item's branch. The plan cannot be changed after this.` })}`}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogClose render={<Button size="sm" variant="outline" />}>
                <T>Cancel</T>
              </AlertDialogClose>
              <Button
                size="sm"
                variant={confirming?.decision === "reject" ? "destructive" : "default"}
                disabled={confirming === null || pending !== null}
                onClick={() => {
                  if (confirming !== null) void decide(confirming.decision, confirming);
                }}
              >
                {confirming?.decision === "reject" ? gt`Reject plan` : gt`Approve plan`}
              </Button>
            </AlertDialogFooter>
          </AlertDialogPopup>
        </AlertDialog>
      </WorkPanelSection>
    </FdCard>
  );
}

/** A labelled control with the message of its field, if any. */
function Field({
  label,
  error,
  children,
}: {
  readonly label: string;
  readonly error: string | undefined;
  readonly children: ReactNode;
}) {
  return (
    <label className="block space-y-1">
      <span className="text-muted-foreground">{label}</span>
      {children}
      {error !== undefined ? <span className="block text-destructive">{error}</span> : null}
    </label>
  );
}

/** One planned task. Its id, kind, risk and likely paths stay the planner's and show read-only. */
function PlanTask({
  task,
  position,
  count,
  errors,
  refused,
  disabled,
  edit,
}: {
  readonly task: FactoryPlanTaskDraft;
  readonly position: number;
  readonly count: number;
  readonly errors: FactoryPlanTaskErrors;
  readonly refused: string | undefined;
  readonly disabled: boolean;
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
    <FdCard as="li" className="text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-foreground text-sm">
          <T>
            Task <Var>{number}</Var>
          </T>
        </span>
        <span className="font-mono text-muted-foreground">{id}</span>
        <Badge variant="outline">{task.base.kind}</Badge>
        {task.base.risk === "high" ? (
          <Badge variant="warning">
            <T>High risk</T>
          </Badge>
        ) : null}
        <div className="flex-1" />
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Move task ${{ number }} up`}
          disabled={disabled || position === 0}
          onClick={() => edit((draft) => moveFactoryPlanTask(draft, id, -1))}
        >
          <ArrowUpIcon />
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Move task ${{ number }} down`}
          disabled={disabled || position === count - 1}
          onClick={() => edit((draft) => moveFactoryPlanTask(draft, id, 1))}
        >
          <ArrowDownIcon />
        </Button>
        <Button
          size="icon-xs"
          variant="ghost-destructive"
          aria-label={gt`Remove task ${{ number }} from the plan`}
          disabled={disabled || count === 1}
          onClick={() => edit((draft) => removeFactoryPlanTask(draft, id))}
        >
          <XIcon />
        </Button>
      </div>
      {refused !== undefined ? <p className="text-destructive">{refused}</p> : null}
      <Field label={gt({ context: "a planned task's title" })`Title`} error={errors.title}>
        <Input
          size="sm"
          aria-invalid={errors.title !== undefined}
          disabled={disabled}
          value={task.title}
          onChange={(event) => {
            const title = event.target.value;
            edit((draft) => editFactoryPlanTask(draft, id, { title }));
          }}
        />
      </Field>
      <Field label={gt({ context: "a planned task's summary" })`Summary`} error={errors.summary}>
        <Textarea
          size="sm"
          aria-invalid={errors.summary !== undefined}
          disabled={disabled}
          value={task.summary}
          onChange={(event) => {
            const summary = event.target.value;
            edit((draft) => editFactoryPlanTask(draft, id, { summary }));
          }}
        />
      </Field>
      <div className="space-y-2">
        <span className="text-muted-foreground">
          <T>Acceptance criteria and their tests</T>
        </span>
        {task.acceptance.map((text, index) => {
          const criterion = index + 1;
          return (
            // Criteria are numbered by position, and test plan entries name them by it.
            // oxlint-disable-next-line react/no-array-index-key -- a criterion is its position
            <div key={index} className="space-y-1.5 border-l border-border/70 ps-3">
              <div className="flex items-start gap-2">
                <span className="pt-1">{criterion}.</span>
                <Textarea
                  size="sm"
                  aria-label={gt`Criterion ${{ criterion }} of task ${{ number }}`}
                  aria-invalid={errors[`acceptance.${criterion}`] !== undefined}
                  disabled={disabled}
                  value={text}
                  onChange={(event) => {
                    const value = event.target.value;
                    edit((draft) => editFactoryPlanCriterion(draft, id, criterion, value));
                  }}
                />
                <Button
                  size="icon-xs"
                  variant="ghost-destructive"
                  aria-label={gt`Remove criterion ${{ criterion }} and its tests`}
                  disabled={disabled}
                  onClick={() => edit((draft) => removeFactoryPlanCriterion(draft, id, criterion))}
                >
                  <XIcon />
                </Button>
              </div>
              {errors[`acceptance.${criterion}`] !== undefined ? (
                <p className="text-destructive">{errors[`acceptance.${criterion}`]}</p>
              ) : null}
              {task.testPlan.map((entry, entryIndex) =>
                entry.criterion === criterion ? (
                  <TestPlanEntry
                    // oxlint-disable-next-line react/no-array-index-key -- entries are positional
                    key={entryIndex}
                    taskId={id}
                    index={entryIndex}
                    entry={entry}
                    errors={errors}
                    disabled={disabled}
                    edit={edit}
                  />
                ) : null,
              )}
              {errors[`acceptance.${criterion}.testPlan`] !== undefined ? (
                <p className="text-destructive">{errors[`acceptance.${criterion}.testPlan`]}</p>
              ) : null}
              <Button
                size="xs"
                variant="outline"
                disabled={disabled}
                onClick={() => edit((draft) => addFactoryTestPlanEntry(draft, id, criterion))}
              >
                <T>
                  Add a test for criterion <Var>{criterion}</Var>
                </T>
              </Button>
            </div>
          );
        })}
        {unassigned.map((index) => (
          <TestPlanEntry
            key={`unassigned:${index}`}
            taskId={id}
            index={index}
            entry={task.testPlan[index]!}
            errors={errors}
            disabled={disabled}
            edit={edit}
          />
        ))}
        {errors.acceptance !== undefined ? (
          <p className="text-destructive">{errors.acceptance}</p>
        ) : null}
        {errors.testPlan !== undefined ? (
          <p className="text-destructive">{errors.testPlan}</p>
        ) : null}
        <Button
          size="xs"
          variant="outline"
          disabled={disabled}
          onClick={() => edit((draft) => addFactoryPlanCriterion(draft, id))}
        >
          <T>Add a criterion</T>
        </Button>
      </div>
      {task.base.likelyPaths.length > 0 ? (
        <p className="break-words text-muted-foreground">
          <T>
            Likely paths:{" "}
            <Var>
              <span className="font-mono">{task.base.likelyPaths.join(", ")}</span>
            </Var>
          </T>
        </p>
      ) : null}
    </FdCard>
  );
}

/** A test plan entry: its check, and the paths of its evidence, each in its own field. */
function TestPlanEntry({
  taskId,
  index,
  entry,
  errors,
  disabled,
  edit,
}: {
  readonly taskId: FactoryTaskId;
  readonly index: number;
  readonly entry: FactoryPlanTaskDraft["testPlan"][number];
  readonly errors: FactoryPlanTaskErrors;
  readonly disabled: boolean;
  readonly edit: EditDraft;
}) {
  const gt = useGT();
  const setPaths = (paths: ReadonlyArray<string>) =>
    edit((draft) => editFactoryTestPlanEntry(draft, taskId, index, { paths }));
  const check = errors[`testPlan.${index}.check`];
  const paths = errors[`testPlan.${index}.paths`];
  const criterion = errors[`testPlan.${index}.criterion`];
  return (
    <div className="space-y-1 ps-4">
      <div className="flex items-start gap-2">
        <Textarea
          size="sm"
          aria-label={gt`Test for criterion ${{ criterion: entry.criterion }}`}
          aria-invalid={check !== undefined}
          placeholder={gt`How the criterion is checked`}
          disabled={disabled}
          value={entry.check}
          onChange={(event) => {
            const value = event.target.value;
            edit((draft) => editFactoryTestPlanEntry(draft, taskId, index, { check: value }));
          }}
        />
        <Button
          size="icon-xs"
          variant="ghost-destructive"
          aria-label={gt`Remove this test for criterion ${{ criterion: entry.criterion }}`}
          disabled={disabled}
          onClick={() => edit((draft) => removeFactoryTestPlanEntry(draft, taskId, index))}
        >
          <XIcon />
        </Button>
      </div>
      {check !== undefined ? <p className="text-destructive">{check}</p> : null}
      {criterion !== undefined ? <p className="text-destructive">{criterion}</p> : null}
      {entry.paths.map((path, at) => (
        // oxlint-disable-next-line react/no-array-index-key -- a path is its position
        <div key={at} className="flex items-center gap-2">
          <Input
            size="sm"
            font="mono"
            aria-label={gt`Evidence path ${{ position: at + 1 }}`}
            aria-invalid={paths !== undefined}
            disabled={disabled}
            value={path}
            onChange={(event) =>
              setPaths(
                entry.paths.map((value, other) => (other === at ? event.target.value : value)),
              )
            }
          />
          <Button
            size="icon-xs"
            variant="ghost-destructive"
            aria-label={gt`Remove evidence path ${{ position: at + 1 }}`}
            disabled={disabled}
            onClick={() => setPaths(entry.paths.filter((_, other) => other !== at))}
          >
            <XIcon />
          </Button>
        </div>
      ))}
      {paths !== undefined ? <p className="text-destructive">{paths}</p> : null}
      <Button
        size="xs"
        variant="ghost"
        disabled={disabled}
        onClick={() => setPaths([...entry.paths, ""])}
      >
        <T>Add an evidence path</T>
      </Button>
    </div>
  );
}

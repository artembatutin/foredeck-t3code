import {
  addFactoryReviewer,
  factoryAddReviewerBlocked,
  type FactoryPipelineDraft,
  type FactoryReviewerDraft,
  type FactorySettingsDraft,
  type FactorySettingsErrors,
  moveFactoryReviewer,
  removeFactoryReviewer,
  updateFactoryReviewer,
} from "@t3tools/client-runtime/fd/factory";
import type { ServerConfig } from "@t3tools/contracts";
import { msg, T, useGT, useMessages, type Msg } from "gt-react";
import { ArrowDownIcon, ArrowUpIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { Switch } from "../../components/ui/switch";
import { Textarea } from "../../components/ui/textarea";
import { Toggle, ToggleGroup } from "../../components/ui/toggle-group";
import { FactorySettingsHeading } from "./FactorySettingsHeading";
import { factoryReviewerModelChoice } from "./settingsSection";

type StepRunner = FactoryPipelineDraft["start"];

const STEP_RUNNERS: ReadonlyArray<{ readonly value: StepRunner; readonly label: string | Msg }> = [
  { value: "owner", label: msg({ context: "who does a delivery pipeline step" })`You` },
  { value: "automatic", label: msg({ context: "who does a delivery pipeline step" })`Automatic` },
];

const PLAN_APPROVAL_DETAIL: Record<FactoryPipelineDraft["planApproval"], string> = {
  owner: msg("Waits for you to approve the plan."),
  automatic: msg("Starts the tasks as soon as the plan is ready."),
};

/** The delivery stages a project decides, in run order; the ones that always run are one line. */
export function PipelineEditor({
  draft,
  errors,
  providers,
  disabled,
  scheduledStartNotice,
  onOpenScheduledTasks,
  onDraft,
}: {
  draft: FactorySettingsDraft;
  errors: FactorySettingsErrors;
  providers: ServerConfig["providers"];
  disabled: boolean;
  /** Names the scheduled tasks that also start items; null when there are none. */
  scheduledStartNotice: string | null;
  onOpenScheduledTasks: () => void;
  onDraft: (draft: FactorySettingsDraft) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { pipeline } = draft;
  const setPipeline = (change: Partial<FactoryPipelineDraft>) =>
    onDraft({ ...draft, pipeline: { ...pipeline, ...change } });
  const addBlocked = factoryAddReviewerBlocked(draft);
  const last = pipeline.reviewers.length - 1;
  return (
    <div className="space-y-2">
      <FactorySettingsHeading id="factory-pipeline">
        <T context="the stages a delivery runs through">Pipeline</T>
      </FactorySettingsHeading>
      <p className="text-muted-foreground text-xs">
        <T>
          Stages run in this order. Any reviewer's blocking finding goes back to the author, and
          every reviewer then checks the fix.
        </T>
      </p>
      <ol className="divide-y rounded-md border text-xs">
        <Stage
          label={gt({ context: "delivery stage that starts an item" })`Start`}
          detail={
            pipeline.start === "automatic"
              ? gt`Starts queued items by itself, highest priority first.`
              : gt`Waits for you to start each item.`
          }
          control={
            <StepRunnerChoice
              label={gt({ context: "delivery stage that starts an item" })`Start`}
              value={pipeline.start}
              disabled={disabled}
              onChange={(start) => setPipeline({ start })}
            />
          }
          notice={
            pipeline.start === "automatic" && scheduledStartNotice !== null ? (
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-warning-foreground">{scheduledStartNotice}</p>
                <Button size="xs" variant="outline" onClick={onOpenScheduledTasks}>
                  <T>Open scheduled tasks</T>
                </Button>
              </div>
            ) : undefined
          }
        />
        <Stage
          label={gt`Approve plan`}
          detail={messages(PLAN_APPROVAL_DETAIL[pipeline.planApproval])}
          control={
            <StepRunnerChoice
              label={gt`Approve plan`}
              value={pipeline.planApproval}
              disabled={disabled}
              onChange={(planApproval) => setPipeline({ planApproval })}
            />
          }
        />
        <Stage
          label={gt`Code review`}
          detail={gt`The built-in review of the change.`}
          control={
            <div className="flex items-center gap-2">
              <span className="text-muted-foreground">
                {pipeline.codeReview
                  ? gt({ context: "state of an on/off switch" })`On`
                  : gt({ context: "state of an on/off switch" })`Off`}
              </span>
              <Switch
                size="sm"
                aria-label={gt`Code review`}
                disabled={disabled}
                checked={pipeline.codeReview}
                onCheckedChange={(checked) => setPipeline({ codeReview: Boolean(checked) })}
              />
            </div>
          }
        />
        {pipeline.reviewers.map((reviewer, index) => (
          <li key={reviewer.id} className="p-3">
            <ReviewerEditor
              reviewer={reviewer}
              position={index + 1}
              first={index === 0}
              last={index === last}
              errors={errors}
              providers={providers}
              disabled={disabled}
              onChange={(change) => onDraft(updateFactoryReviewer(draft, reviewer.id, change))}
              onMove={(offset) => onDraft(moveFactoryReviewer(draft, reviewer.id, offset))}
              onRemove={() => onDraft(removeFactoryReviewer(draft, reviewer.id))}
            />
          </li>
        ))}
        <li className="flex flex-wrap items-center gap-2 p-3">
          <Button
            size="xs"
            variant="outline"
            disabled={disabled || addBlocked !== undefined}
            onClick={() => onDraft(addFactoryReviewer(draft))}
          >
            <T>Add reviewer</T>
          </Button>
          {addBlocked !== undefined ? (
            <span className="text-muted-foreground">{addBlocked}</span>
          ) : null}
        </li>
        <Stage
          label={gt({ context: "delivery stage that merges the pull request" })`Merge`}
          detail={
            pipeline.merge === "automatic"
              ? gt`Merges the pull request once its reviews pass, and marks the item done.`
              : gt`Waits for you to merge the pull request.`
          }
          control={
            <StepRunnerChoice
              label={gt({ context: "delivery stage that merges the pull request" })`Merge`}
              value={pipeline.merge}
              disabled={disabled}
              onChange={(merge) => setPipeline({ merge })}
            />
          }
        />
      </ol>
      <p className="text-muted-foreground text-xs">
        <T>Plan, author, verify, pull request and follow-through run by themselves in between.</T>
      </p>
      {errors["pipeline.review"] ? (
        <p className="text-destructive text-xs">{errors["pipeline.review"]}</p>
      ) : null}
    </div>
  );
}

/** Whether the owner or Factory does a stage. Pressing the chosen option again changes nothing. */
function StepRunnerChoice({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string;
  value: StepRunner;
  disabled: boolean;
  onChange: (value: StepRunner) => void;
}) {
  const messages = useMessages();
  return (
    <ToggleGroup
      aria-label={label}
      value={[value]}
      disabled={disabled}
      onValueChange={(next) => {
        const runner = STEP_RUNNERS.find((entry) => entry.value === next[0]);
        if (runner !== undefined) onChange(runner.value);
      }}
    >
      {STEP_RUNNERS.map((entry) => (
        <Toggle key={entry.value} value={entry.value}>
          {messages(entry.label)}
        </Toggle>
      ))}
    </ToggleGroup>
  );
}

function Stage({
  label,
  detail,
  control,
  notice,
}: {
  label: string;
  detail?: string | undefined;
  control?: ReactNode;
  notice?: ReactNode;
}) {
  return (
    <li className="space-y-2 p-3">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="font-medium">{label}</p>
          {detail !== undefined ? <p className="text-muted-foreground">{detail}</p> : null}
        </div>
        {control !== undefined ? <div className="shrink-0">{control}</div> : null}
      </div>
      {notice}
    </li>
  );
}

function ReviewerEditor({
  reviewer,
  position,
  first,
  last,
  errors,
  providers,
  disabled,
  onChange,
  onMove,
  onRemove,
}: {
  reviewer: FactoryReviewerDraft;
  position: number;
  first: boolean;
  last: boolean;
  errors: FactorySettingsErrors;
  providers: ServerConfig["providers"];
  disabled: boolean;
  onChange: (change: Partial<Omit<FactoryReviewerDraft, "id">>) => void;
  onMove: (offset: -1 | 1) => void;
  onRemove: () => void;
}) {
  const gt = useGT();
  const title = reviewer.name.trim() || gt`Reviewer ${{ position }}`;
  const nameError = errors[`pipeline.reviewers.${reviewer.id}.name`];
  const instructionsError = errors[`pipeline.reviewers.${reviewer.id}.instructions`];
  const choice = factoryReviewerModelChoice(providers, reviewer.model);
  const selected = choice.options.find((option) => option.value === choice.value);
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <p className="font-medium">{title}</p>
        <div className="flex gap-1">
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Move ${{ title }} earlier`}
            disabled={disabled || first}
            onClick={() => onMove(-1)}
          >
            <ArrowUpIcon />
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Move ${{ title }} later`}
            disabled={disabled || last}
            onClick={() => onMove(1)}
          >
            <ArrowDownIcon />
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Remove ${{ title }}`}
            disabled={disabled}
            onClick={onRemove}
          >
            <XIcon />
          </Button>
        </div>
      </div>
      <label className="block space-y-1">
        <span className="text-muted-foreground">
          <T context="label of a reviewer's name field">Name</T>
        </span>
        <Input
          size="sm"
          aria-label={gt`${{ title }} name`}
          aria-invalid={nameError !== undefined}
          placeholder={gt`For example Security`}
          disabled={disabled}
          value={reviewer.name}
          onChange={(event) => onChange({ name: event.target.value })}
        />
        {nameError ? <span className="block text-destructive">{nameError}</span> : null}
      </label>
      <label className="block space-y-1">
        <span className="text-muted-foreground">
          <T context="label of a reviewer's instructions field">Instructions</T>
        </span>
        <Textarea
          size="sm"
          aria-label={gt`${{ title }} instructions`}
          aria-invalid={instructionsError !== undefined}
          placeholder={gt`What this reviewer checks`}
          disabled={disabled}
          value={reviewer.instructions}
          onChange={(event) => onChange({ instructions: event.target.value })}
        />
        {instructionsError ? (
          <span className="block text-destructive">{instructionsError}</span>
        ) : null}
      </label>
      <label className="block space-y-1">
        <span className="text-muted-foreground">
          <T context="label of a reviewer's AI model picker">Model</T>
        </span>
        <Select
          value={choice.value}
          disabled={disabled}
          onValueChange={(value) => {
            const option = choice.options.find((entry) => entry.value === value);
            if (option !== undefined) onChange({ model: option.selection });
          }}
        >
          <SelectTrigger aria-label={gt`${{ title }} model`} size="sm">
            <SelectValue>{selected?.label}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {choice.options.map((option) => (
              <SelectItem key={option.value} value={option.value} disabled={option.unavailable}>
                {option.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        {selected?.unavailable ? (
          <span className="block text-warning-foreground">
            <T>This environment no longer offers that model; it stays saved until you change it.</T>
          </span>
        ) : null}
      </label>
    </div>
  );
}

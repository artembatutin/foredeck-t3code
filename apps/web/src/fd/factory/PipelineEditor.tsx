import {
  addFactoryReviewer,
  factoryAddReviewerBlocked,
  type FactoryPipelineDraft,
  type FactoryReviewerDraft,
  type FactorySettingsDraft,
  type FactorySettingsErrors,
  FACTORY_STAGE_STEP_KEYS,
  factoryRepositoryMergeOrder,
  type FactoryStageStepKey,
  factoryStepLabel,
  moveFactoryRepository,
  moveFactoryReviewer,
  removeFactoryReviewer,
  updateFactoryReviewer,
  withFactoryProjectRepositories,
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
import { Textarea } from "../../components/ui/textarea";
import { Toggle, ToggleGroup } from "../../components/ui/toggle-group";
import { FdSwitchRow } from "../settings-rows";
import { FactorySettingsHeading } from "./FactorySettingsHeading";
import { factoryReviewerModelChoice } from "./settingsSection";

type StepRunner = FactoryPipelineDraft["start"];

const STEP_RUNNERS: ReadonlyArray<{ readonly value: StepRunner; readonly label: string | Msg }> = [
  { value: "owner", label: msg({ context: "who does a delivery pipeline step" })`You` },
  { value: "automatic", label: msg({ context: "who does a delivery pipeline step" })`Automatic` },
];

/** The Pipeline block's name, which its heading and the Factory settings link to it share. */
export const PIPELINE_LABEL = msg({ context: "the stages a delivery runs through" })`Pipeline`;

/** What a step the project cannot change does, in one line. */
const FIXED_STEP_DETAILS: Partial<Record<FactoryStageStepKey, string | Msg>> = {
  author: msg`An agent writes the change on its own branch.`,
  verify: msg`Runs the verify command; a failure goes back to the author.`,
  pr: msg`Opens the pull request.`,
};

/** A project's steps, as a single item's stage strip names and orders them. */
const PIPELINE_STEPS = FACTORY_STAGE_STEP_KEYS.filter(
  (key) => key !== "plan" && key !== "approve_plan",
);

/** One row per stage-strip step, after the queue's choice; only the steps a project decides hold a control. */
export function PipelineEditor({
  draft,
  errors,
  providers,
  disabled,
  scheduledStartNotice,
  onOpenScheduledTasks,
  onDraft,
  repositories = null,
}: {
  draft: FactorySettingsDraft;
  errors: FactorySettingsErrors;
  providers: ServerConfig["providers"];
  disabled: boolean;
  /** Names the scheduled tasks that also start items; null when there are none. */
  scheduledStartNotice: string | null;
  onOpenScheduledTasks: () => void;
  onDraft: (draft: FactorySettingsDraft) => void;
  /**
   * The project's repositories by path in the project folder, once read; null until then. A
   * project of several gets their merge order under Merge.
   */
  repositories?: ReadonlyArray<string> | null;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { pipeline } = draft;
  const setPipeline = (change: Partial<FactoryPipelineDraft>) =>
    onDraft({ ...draft, pipeline: { ...pipeline, ...change } });
  const addBlocked = factoryAddReviewerBlocked(draft);
  const last = pipeline.reviewers.length - 1;
  const startLabel = gt({
    context: "pipeline choice of who starts queued Work items",
  })`Start queued items`;
  const intakeLabel = gt({
    context: "pipeline choice of who authorizes work the rater proposes",
  })`Authorize the rater's proposals`;
  const step = (key: FactoryStageStepKey) => {
    const label = factoryStepLabel(key, messages);
    switch (key) {
      case "review":
        return (
          <Stage
            key={key}
            label={label}
            detail={gt`Any reviewer's blocking finding goes back to the author, and every reviewer then checks the fix.`}
          >
            <ol className="divide-y rounded-md border">
              <li className="p-3">
                <FdSwitchRow
                  label={<span className="font-medium">{gt`Code review`}</span>}
                  help={gt`The built-in review of the change.`}
                  disabled={disabled}
                  checked={pipeline.codeReview}
                  onCheckedChange={(codeReview) => setPipeline({ codeReview })}
                />
              </li>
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
                    onChange={(change) =>
                      onDraft(updateFactoryReviewer(draft, reviewer.id, change))
                    }
                    onMove={(offset) => onDraft(moveFactoryReviewer(draft, reviewer.id, offset))}
                    onRemove={() => onDraft(removeFactoryReviewer(draft, reviewer.id))}
                  />
                </li>
              ))}
            </ol>
            <div className="flex flex-wrap items-center gap-2">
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
            </div>
            {errors["pipeline.review"] ? (
              <p className="text-destructive">{errors["pipeline.review"]}</p>
            ) : null}
          </Stage>
        );
      case "merge":
        return (
          <Stage
            key={key}
            label={label}
            detail={
              pipeline.merge === "automatic"
                ? gt`Merges the pull request once its reviews pass, and marks the item done.`
                : gt`Waits for you to merge the pull request.`
            }
            control={
              <StepRunnerChoice
                label={label}
                value={pipeline.merge}
                disabled={disabled}
                onChange={(merge) => setPipeline({ merge })}
              />
            }
          >
            {repositories !== null && repositories.length > 1 ? (
              <RepositoryMergeOrder
                draft={withFactoryProjectRepositories(draft, repositories)}
                disabled={disabled}
                onDraft={onDraft}
              />
            ) : null}
          </Stage>
        );
      default: {
        const detail = FIXED_STEP_DETAILS[key];
        return (
          <Stage
            key={key}
            label={label}
            detail={detail === undefined ? undefined : messages(detail)}
          />
        );
      }
    }
  };
  return (
    <div className="space-y-2">
      <FactorySettingsHeading id="factory-pipeline">
        {messages(PIPELINE_LABEL)}
      </FactorySettingsHeading>
      <p className="text-muted-foreground text-xs">
        <T>Steps run in this order, under the names an item's stage strip shows.</T>
      </p>
      <ol className="divide-y rounded-md border text-xs">
        <Stage
          label={startLabel}
          detail={
            pipeline.start === "automatic"
              ? gt`Starts queued items by itself, highest priority first.`
              : gt`Waits for you to start each item.`
          }
          control={
            <StepRunnerChoice
              label={startLabel}
              value={pipeline.start}
              disabled={disabled}
              onChange={(start) => setPipeline({ start })}
            />
          }
        >
          {pipeline.start === "automatic" && scheduledStartNotice !== null ? (
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-warning-foreground">{scheduledStartNotice}</p>
              <Button size="xs" variant="outline" onClick={onOpenScheduledTasks}>
                <T>Open scheduled tasks</T>
              </Button>
            </div>
          ) : null}
        </Stage>
        <Stage
          label={intakeLabel}
          detail={
            draft.intake === "automatic"
              ? gt`The project assistant authorizes them within the project's limits. A proposal that changes Factory's own checks or settings still waits for you.`
              : gt`Waits for you to authorize each proposal the rater makes.`
          }
          control={
            <StepRunnerChoice
              label={intakeLabel}
              value={draft.intake}
              disabled={disabled}
              onChange={(intake) => onDraft({ ...draft, intake })}
            />
          }
        />
        {PIPELINE_STEPS.map(step)}
      </ol>
    </div>
  );
}

/**
 * The order a delivery's pull requests merge in, across the project's repositories. Each moves one
 * place at a time with its buttons, which the keyboard reaches and presses as any other.
 */
function RepositoryMergeOrder({
  draft,
  disabled,
  onDraft,
}: {
  draft: FactorySettingsDraft;
  disabled: boolean;
  onDraft: (draft: FactorySettingsDraft) => void;
}) {
  const gt = useGT();
  const order = factoryRepositoryMergeOrder(draft);
  const last = order.length - 1;
  const heading = gt`Merge order`;
  return (
    <div className="space-y-1">
      <p className="font-medium">{heading}</p>
      <p className="text-muted-foreground">
        {gt`A delivery's pull requests merge in this order. If one fails to merge, the rest stay open.`}
      </p>
      <ol aria-label={heading} className="divide-y rounded-md border">
        {order.map((path, index) => {
          const name =
            path === ""
              ? gt({ context: "the repository that is the project folder itself" })`project folder`
              : path;
          return (
            <li key={path} className="flex items-center justify-between gap-2 px-3 py-1.5">
              <span className="truncate">
                <span className="text-muted-foreground tabular-nums">{index + 1}. </span>
                {name}
              </span>
              <div className="flex shrink-0 gap-1">
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`Move ${{ name }} earlier`}
                  disabled={disabled || index === 0}
                  onClick={() => onDraft(moveFactoryRepository(draft, path, -1))}
                >
                  <ArrowUpIcon />
                </Button>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`Move ${{ name }} later`}
                  disabled={disabled || index === last}
                  onClick={() => onDraft(moveFactoryRepository(draft, path, 1))}
                >
                  <ArrowDownIcon />
                </Button>
              </div>
            </li>
          );
        })}
      </ol>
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
  children,
}: {
  label: string;
  detail?: string | undefined;
  control?: ReactNode;
  children?: ReactNode;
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
      {children}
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
            variant="ghost-destructive"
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

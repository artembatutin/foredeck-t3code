import {
  addFactoryReviewer,
  factoryAddReviewerBlocked,
  type FactoryPipelineDraft,
  type FactoryReviewerDraft,
  type FactorySettingsDraft,
  type FactorySettingsErrors,
  factoryRepositoryMergeOrder,
  factoryStepLabel,
  moveFactoryRepository,
  moveFactoryReviewer,
  removeFactoryReviewer,
  updateFactoryReviewer,
  withFactoryProjectRepositories,
} from "@t3tools/client-runtime/fd/factory";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { msg, T, useGT, useMessages, type Msg } from "gt-react";
import { ArrowDownIcon, ArrowUpIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";

import {
  SettingResetButton,
  SettingsRow,
  SettingsSection,
} from "../../components/settings/settingsLayout";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Switch } from "../../components/ui/switch";
import { Textarea } from "../../components/ui/textarea";
import { Toggle, ToggleGroup } from "../../components/ui/toggle-group";
import { SettingHelp } from "../setting-help";
import { SettingsModelPicker } from "../settings-model-picker";
import type { FactorySettingsTarget } from "./settingsSection";

type StepRunner = FactoryPipelineDraft["start"];

const STEP_RUNNERS: ReadonlyArray<{ readonly value: StepRunner; readonly label: string | Msg }> = [
  { value: "owner", label: msg({ context: "who does a delivery pipeline step" })`You` },
  { value: "automatic", label: msg({ context: "who does a delivery pipeline step" })`Automatic` },
];

/** The steps a project decides, in the order a delivery reaches them. */
const PIPELINE_STEPS = ["review", "merge"] as const;

/** Who does each step a project decides, and the reviewers; the other steps hold no choice. */
export function PipelineEditor({
  draft,
  errors,
  target,
  reviewerModel,
  disabled,
  scheduledStartNotice,
  onOpenScheduledTasks,
  onDraft,
  repositories = null,
}: {
  draft: FactorySettingsDraft;
  errors: FactorySettingsErrors;
  target: FactorySettingsTarget;
  /** The reviewer role's model, which a reviewer without its own runs on. */
  reviewerModel: ModelSelection | null;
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
  const step = (key: (typeof PIPELINE_STEPS)[number]) => {
    const label = factoryStepLabel(key, messages);
    switch (key) {
      case "review":
        return (
          <Stage
            key={key}
            label={label}
            detail={gt`Any reviewer's blocking finding goes back to the author, and every reviewer then checks the fix.`}
          >
            <ol className="divide-y rounded-lg border">
              <li className="flex items-center justify-between gap-3 px-3 py-2">
                <span className="text-sm">{gt`Code review`}</span>
                <Switch
                  aria-label={gt`Code review`}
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
                    target={target}
                    reviewerModel={reviewerModel}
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
                <span className="text-muted-foreground text-xs">{addBlocked}</span>
              ) : null}
            </div>
            {errors["pipeline.review"] ? (
              <p className="text-destructive text-xs">{errors["pipeline.review"]}</p>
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
    }
  };
  return (
    <SettingsSection
      id="factory-pipeline"
      title={gt({ context: "the stages a delivery runs through" })`Pipeline`}
      titleAction={
        <SettingHelp about={gt({ context: "the stages a delivery runs through" })`Pipeline`}>
          <T>
            An agent writes the change on its own branch, the verify command checks it, reviewers
            read it, and its pull request merges.
          </T>
        </SettingHelp>
      }
    >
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
            <p className="text-warning-foreground text-xs">{scheduledStartNotice}</p>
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
    </SettingsSection>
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
      <p className="font-medium text-sm">{heading}</p>
      <p className="text-muted-foreground text-xs">
        {gt`A delivery's pull requests merge in this order. If one fails to merge, the rest stay open.`}
      </p>
      <ol aria-label={heading} className="divide-y rounded-lg border text-sm">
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
    <SettingsRow title={label} description={detail} control={control}>
      {children ? <div className="mt-2 space-y-2 pb-2">{children}</div> : null}
    </SettingsRow>
  );
}

function ReviewerEditor({
  reviewer,
  position,
  first,
  last,
  errors,
  target,
  reviewerModel,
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
  target: FactorySettingsTarget;
  reviewerModel: ModelSelection | null;
  disabled: boolean;
  onChange: (change: Partial<Omit<FactoryReviewerDraft, "id">>) => void;
  onMove: (offset: -1 | 1) => void;
  onRemove: () => void;
}) {
  const gt = useGT();
  const title = reviewer.name.trim() || gt`Reviewer ${{ position }}`;
  const nameError = errors[`pipeline.reviewers.${reviewer.id}.name`];
  const instructionsError = errors[`pipeline.reviewers.${reviewer.id}.instructions`];
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <Input
          size="sm"
          className="min-w-0 flex-1"
          aria-label={gt`${{ title }} name`}
          aria-invalid={nameError !== undefined}
          placeholder={gt`For example Security`}
          disabled={disabled}
          value={reviewer.name}
          onChange={(event) => onChange({ name: event.target.value })}
        />
        <div className="flex shrink-0 gap-1">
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
      {nameError ? <p className="text-destructive text-xs">{nameError}</p> : null}
      <Textarea
        size="sm"
        aria-label={gt`${{ title }} instructions`}
        aria-invalid={instructionsError !== undefined}
        placeholder={gt`What this reviewer checks`}
        disabled={disabled}
        value={reviewer.instructions}
        onChange={(event) => onChange({ instructions: event.target.value })}
      />
      {instructionsError ? <p className="text-destructive text-xs">{instructionsError}</p> : null}
      <div className="flex items-start gap-1.5">
        <SettingsModelPicker
          environmentId={target.environmentId}
          projectId={target.projectId}
          value={reviewer.model}
          inherited={reviewerModel}
          defaultLabel={gt`Same as reviewer`}
          ariaLabel={gt`${{ title }} model`}
          disabled={disabled}
          onChange={(model) => onChange({ model })}
        />
        {reviewer.model !== null ? (
          <SettingResetButton
            ariaLabel={gt`Reset ${{ title }} model to default`}
            disabled={disabled}
            onClick={() => onChange({ model: null })}
          />
        ) : null}
      </div>
    </div>
  );
}

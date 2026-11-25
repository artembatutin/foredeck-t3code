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
import { factoryReviewerModelChoice } from "./settingsSection";

const PLAN_APPROVAL: ReadonlyArray<{
  readonly value: FactoryPipelineDraft["planApproval"];
  readonly label: string;
  readonly detail: string;
}> = [
  { value: "owner", label: "Owner", detail: "Waits for you to approve the plan." },
  {
    value: "automatic",
    label: "Automatic",
    detail: "Starts the tasks as soon as the plan is ready.",
  },
];

/** The delivery's stages in run order, with the ones a project can change editable in place. */
export function PipelineEditor({
  draft,
  errors,
  providers,
  disabled,
  onDraft,
}: {
  draft: FactorySettingsDraft;
  errors: FactorySettingsErrors;
  providers: ServerConfig["providers"];
  disabled: boolean;
  onDraft: (draft: FactorySettingsDraft) => void;
}) {
  const { pipeline } = draft;
  const setPipeline = (change: Partial<FactoryPipelineDraft>) =>
    onDraft({ ...draft, pipeline: { ...pipeline, ...change } });
  const approval = PLAN_APPROVAL.find(({ value }) => value === pipeline.planApproval);
  const addBlocked = factoryAddReviewerBlocked(draft);
  const last = pipeline.reviewers.length - 1;
  return (
    <div className="space-y-2">
      <h4 className="font-medium text-sm">Pipeline</h4>
      <p className="text-muted-foreground text-xs">
        Stages run in this order. Any reviewer's blocking finding goes back to the author, and every
        reviewer then checks the fix.
      </p>
      <ol className="divide-y rounded-md border text-xs">
        <Stage label="Plan" detail="Splits a larger delivery into tasks." />
        <Stage
          label="Approve plan"
          detail={approval?.detail}
          control={
            <Select
              value={pipeline.planApproval}
              disabled={disabled}
              onValueChange={(value) => {
                const next = PLAN_APPROVAL.find((entry) => entry.value === value);
                if (next !== undefined) setPipeline({ planApproval: next.value });
              }}
            >
              <SelectTrigger aria-label="Plan approval" size="sm">
                <SelectValue>{approval?.label}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {PLAN_APPROVAL.map((entry) => (
                  <SelectItem key={entry.value} value={entry.value}>
                    {entry.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
        <Stage label="Author" detail="Makes the change." />
        <Stage label="Verify" detail="Runs the verify command." />
        <Stage
          label="Code review"
          detail="The built-in review of the change."
          control={
            <Switch
              size="sm"
              aria-label="Code review"
              disabled={disabled}
              checked={pipeline.codeReview}
              onCheckedChange={(checked) => setPipeline({ codeReview: Boolean(checked) })}
            />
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
            Add reviewer
          </Button>
          {addBlocked !== undefined ? (
            <span className="text-muted-foreground">{addBlocked}</span>
          ) : null}
        </li>
        <Stage label="Pull request" detail="Opens a pull request with the change." />
        <Stage
          label="Follow-through"
          detail="Watches the pull request until it is merged or closed."
        />
      </ol>
      {errors["pipeline.review"] ? (
        <p className="text-destructive text-xs">{errors["pipeline.review"]}</p>
      ) : null}
    </div>
  );
}

function Stage({
  label,
  detail,
  control,
}: {
  label: string;
  detail?: string | undefined;
  control?: ReactNode;
}) {
  return (
    <li className="flex items-center justify-between gap-3 p-3">
      <div>
        <p className="font-medium">{label}</p>
        {detail !== undefined ? <p className="text-muted-foreground">{detail}</p> : null}
      </div>
      {control !== undefined ? <div className="shrink-0">{control}</div> : null}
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
  const title = reviewer.name.trim() || `Reviewer ${position}`;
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
            aria-label={`Move ${title} earlier`}
            disabled={disabled || first}
            onClick={() => onMove(-1)}
          >
            <ArrowUpIcon />
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={`Move ${title} later`}
            disabled={disabled || last}
            onClick={() => onMove(1)}
          >
            <ArrowDownIcon />
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={`Remove ${title}`}
            disabled={disabled}
            onClick={onRemove}
          >
            <XIcon />
          </Button>
        </div>
      </div>
      <label className="block space-y-1">
        <span className="text-muted-foreground">Name</span>
        <Input
          size="sm"
          aria-label={`${title} name`}
          aria-invalid={nameError !== undefined}
          placeholder="For example Security"
          disabled={disabled}
          value={reviewer.name}
          onChange={(event) => onChange({ name: event.target.value })}
        />
        {nameError ? <span className="block text-destructive">{nameError}</span> : null}
      </label>
      <label className="block space-y-1">
        <span className="text-muted-foreground">Instructions</span>
        <Textarea
          size="sm"
          aria-label={`${title} instructions`}
          aria-invalid={instructionsError !== undefined}
          placeholder="What this reviewer checks"
          disabled={disabled}
          value={reviewer.instructions}
          onChange={(event) => onChange({ instructions: event.target.value })}
        />
        {instructionsError ? (
          <span className="block text-destructive">{instructionsError}</span>
        ) : null}
      </label>
      <label className="block space-y-1">
        <span className="text-muted-foreground">Model</span>
        <Select
          value={choice.value}
          disabled={disabled}
          onValueChange={(value) => {
            const option = choice.options.find((entry) => entry.value === value);
            if (option !== undefined) onChange({ model: option.selection });
          }}
        >
          <SelectTrigger aria-label={`${title} model`} size="sm">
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
            This environment no longer offers that model; it stays saved until you change it.
          </span>
        ) : null}
      </label>
    </div>
  );
}

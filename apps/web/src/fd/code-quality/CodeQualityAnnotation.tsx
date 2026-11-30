import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import type { CodeQualityIssue, CodeQualityTriageAction } from "@t3tools/contracts/fd/code-quality";
import { useState } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { useAtomCommand } from "../../state/use-atom-command";
import { type CodeQualityLineGroup, coverageLabel, impactLabel } from "./annotations.logic";
import { codeQualityCommands } from "./state";

export interface CodeQualityTarget {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly number: number;
}

const STATUS_LABELS = {
  accepted: "Accepted",
  false_positive: "False positive",
  fixed: "Fixed",
} as const;

const failureText = (result: {
  readonly cause: Parameters<typeof squashAtomCommandFailure>[0]["cause"];
}) => {
  const error = squashAtomCommandFailure(result);
  return error instanceof Error && error.message.trim().length > 0
    ? error.message
    : "The SonarQube request failed.";
};

/**
 * One SonarQube issue under its line: read-only facts, then what the owner can do about it.
 * Accepting and dismissing ask for the reason SonarQube keeps with the issue.
 */
function IssueCard({
  issue,
  target,
  canTriage,
  onChanged,
  onFix,
}: {
  readonly issue: CodeQualityIssue;
  readonly target: CodeQualityTarget;
  readonly canTriage: boolean;
  readonly onChanged: () => void;
  readonly onFix: ((issue: CodeQualityIssue, text: string) => void) | undefined;
}) {
  const triage = useAtomCommand(codeQualityCommands.triage);
  const describe = useAtomCommand(codeQualityCommands.describeIssue);
  const permitted = useAtomValue(codeQualityCommands.triage.permissionAtom(target.environmentId));
  const [asking, setAsking] = useState<Exclude<CodeQualityTriageAction, "reopen"> | null>(null);
  const [reason, setReason] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mayTriage = canTriage && permitted;

  const apply = async (action: CodeQualityTriageAction, why?: string) => {
    setPending(true);
    setError(null);
    const result = await triage({
      environmentId: target.environmentId,
      input: {
        projectId: target.projectId,
        number: target.number,
        issueKey: issue.key,
        action,
        ...(why === undefined ? {} : { reason: why }),
      },
    });
    setPending(false);
    if (result._tag !== "Success") {
      setError(failureText(result));
      return;
    }
    setAsking(null);
    setReason("");
    onChanged();
  };

  const fix = async () => {
    if (onFix === undefined) return;
    setPending(true);
    setError(null);
    const result = await describe({
      environmentId: target.environmentId,
      input: { projectId: target.projectId, number: target.number, issueKey: issue.key },
    });
    setPending(false);
    if (result._tag === "Success") onFix(issue, result.value.text);
    else setError(failureText(result));
  };

  return (
    <div
      className="mx-3 my-2 space-y-2 rounded-xl border border-border/70 bg-background p-3 text-sm shadow-sm"
      data-code-quality-issue={issue.key}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge variant="outline">SonarQube</Badge>
        {issue.impacts.map((impact) => (
          <Badge key={impact.softwareQuality} variant="warning">
            {impactLabel(impact)}
          </Badge>
        ))}
        {issue.impacts.length === 0 && issue.severity !== null ? (
          <Badge variant="warning">{issue.severity.toLowerCase()}</Badge>
        ) : null}
        {issue.status === "open" ? null : (
          <Badge variant="secondary">{STATUS_LABELS[issue.status]}</Badge>
        )}
        <span className="min-w-0 truncate text-muted-foreground text-xs">{issue.ruleName}</span>
      </div>
      <p className="text-foreground">{issue.message}</p>
      {issue.locations.length > 0 ? (
        <ol className="list-decimal space-y-0.5 pl-5 text-muted-foreground text-xs">
          {issue.locations.map((location, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- steps are ordered and never reorder.
            <li key={index}>
              <span className="font-mono">
                {location.path ?? "unknown file"}
                {location.line === null ? "" : `:${location.line}`}
              </span>{" "}
              {location.message}
            </li>
          ))}
        </ol>
      ) : null}
      {issue.proposal ? (
        <p className="rounded-md bg-muted/60 px-2 py-1.5 text-muted-foreground text-xs">
          {issue.proposal.proposedBy} proposes this is a false positive: {issue.proposal.reason}
        </p>
      ) : null}
      {asking === null ? null : (
        <form
          className="flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void apply(asking, reason);
          }}
        >
          <Input
            size="sm"
            autoFocus
            aria-label="Reason"
            placeholder={
              asking === "accept" ? "Why this is accepted" : "Why this is a false positive"
            }
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
          <Button type="submit" size="xs" disabled={pending || reason.trim().length === 0}>
            {asking === "accept" ? "Accept" : "Mark false positive"}
          </Button>
          <Button type="button" size="xs" variant="ghost" onClick={() => setAsking(null)}>
            Cancel
          </Button>
        </form>
      )}
      {error === null ? null : <p className="text-destructive-foreground text-xs">{error}</p>}
      <div className="flex flex-wrap items-center gap-1.5">
        {onFix !== undefined && issue.status === "open" ? (
          <Button size="xs" variant="outline" disabled={pending} onClick={() => void fix()}>
            Fix in thread
          </Button>
        ) : null}
        {mayTriage && issue.status === "open" && asking === null ? (
          <>
            {issue.proposal ? (
              <Button
                size="xs"
                variant="outline"
                disabled={pending}
                onClick={() => void apply("false_positive", issue.proposal?.reason)}
              >
                Apply proposal
              </Button>
            ) : null}
            <Button
              size="xs"
              variant="ghost"
              disabled={pending}
              onClick={() => setAsking("accept")}
            >
              Accept
            </Button>
            <Button
              size="xs"
              variant="ghost"
              disabled={pending}
              onClick={() => {
                setReason(issue.proposal?.reason ?? "");
                setAsking("false_positive");
              }}
            >
              False positive
            </Button>
          </>
        ) : null}
        {mayTriage && (issue.status === "accepted" || issue.status === "false_positive") ? (
          <Button size="xs" variant="ghost" disabled={pending} onClick={() => void apply("reopen")}>
            Reopen
          </Button>
        ) : null}
        <Button
          size="xs"
          variant="link"
          render={<a href={issue.url} target="_blank" rel="noreferrer" />}
        >
          Open in SonarQube
        </Button>
      </div>
    </div>
  );
}

/** What SonarQube says at one line of the diff: its issues, then the lines tests miss. */
export function CodeQualityAnnotation({
  group,
  target,
  canTriage,
  onChanged,
  onFix,
}: {
  readonly group: CodeQualityLineGroup;
  readonly target: CodeQualityTarget;
  readonly canTriage: boolean;
  readonly onChanged: () => void;
  readonly onFix?: ((issue: CodeQualityIssue, text: string) => void) | undefined;
}) {
  return (
    <>
      {group.issues.map((issue) => (
        <IssueCard
          key={issue.key}
          issue={issue}
          target={target}
          canTriage={canTriage}
          onChanged={onChanged}
          onFix={onFix}
        />
      ))}
      {group.coverage.map((run) => (
        <p
          key={`${run.start}:${run.state}`}
          className="mx-3 my-1 border-warning/60 border-l-2 pl-2 text-muted-foreground text-xs"
          data-code-quality-coverage={run.state}
        >
          {coverageLabel(run)}
        </p>
      ))}
    </>
  );
}

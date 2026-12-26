import {
  branchKeepReasonText,
  type CleanupChoice,
  cleanupChoices,
  cleanupTargetKey,
} from "@t3tools/client-runtime/fd/branch-hygiene";
import type {
  CleanupOutcome,
  CleanupPreview,
  CleanupTarget,
} from "@t3tools/contracts/fd/branch-hygiene";
import { T, useGT, useMessages, Var } from "gt-react";
import { type ReactNode, useState } from "react";

import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { useEnvironmentQuery } from "../../state/query";
import { FdFailure, FdInlineError, FdNotice, FdSectionLoading } from "../states";
import { branchHygieneEnvironment } from "./state";
import { cleanupOutcomeText, targetName } from "./outcome";
import type { BranchProject, useBranchActions } from "./useBranchActions";

/** Rows shown of a long group before the rest are asked for. */
const GROUP_ROWS = 100;

/** The dry run of cleaning up merged work, and its confirmation: nothing goes until Delete. */
export function CleanupDialog({
  project,
  actions,
  open,
  onOpenChange,
}: {
  project: BranchProject;
  actions: ReturnType<typeof useBranchActions>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const busy = actions.pending === "remove";
  return (
    <Dialog open={open} onOpenChange={(next) => (busy ? undefined : onOpenChange(next))}>
      <DialogPopup>{open ? <CleanupBody project={project} actions={actions} /> : null}</DialogPopup>
    </Dialog>
  );
}

function CleanupBody({
  project,
  actions,
}: {
  project: BranchProject;
  actions: ReturnType<typeof useBranchActions>;
}) {
  const gt = useGT();
  const query = useEnvironmentQuery(
    branchHygieneEnvironment.preview({
      environmentId: project.environmentId,
      input: { projectId: project.projectId },
    }),
  );
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const [added, setAdded] = useState<ReadonlySet<string>>(new Set());
  // What was confirmed stays on screen: the preview itself changes as branches go.
  const [run, setRun] = useState<{
    readonly preview: CleanupPreview;
    readonly total: number;
    readonly outcomes: ReadonlyArray<CleanupOutcome>;
    readonly finished: boolean;
  } | null>(null);
  const preview = run?.preview ?? query.data;
  const choices = preview === null ? [] : cleanupChoices(preview, left, added);
  const toggle = (set: ReadonlySet<string>, key: string) => {
    const next = new Set(set);
    if (!next.delete(key)) next.add(key);
    return next;
  };
  const confirm = async (confirmed: CleanupPreview, chosen: ReadonlyArray<CleanupChoice>) => {
    const started = { preview: confirmed, total: chosen.length, finished: false };
    setRun({ ...started, outcomes: [] });
    const { outcomes } = await actions.remove(chosen, (so) => setRun({ ...started, outcomes: so }));
    setRun({ ...started, outcomes, finished: true });
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <T>Clean up merged work</T>
        </DialogTitle>
        <DialogDescription>
          {run === null
            ? gt`Nothing is deleted until you confirm. A deleted branch can be restored from this page until you reload the app.`
            : run.finished
              ? gt`Finished.`
              : gt`Deleting…`}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        {preview === null ? (
          query.error === null ? (
            <FdSectionLoading label={gt`Finding merged branches and worktrees`} />
          ) : (
            <FdFailure message={query.error} onRetry={query.refresh} />
          )
        ) : run === null ? (
          <div className="space-y-4 text-sm">
            <PullRequestNotice preview={preview} />
            <MergedGroups
              preview={preview}
              left={left}
              onToggle={(key) => setLeft(toggle(left, key))}
            />
            <Proposals
              preview={preview}
              added={added}
              onToggle={(key) => setAdded(toggle(added, key))}
            />
            <Kept preview={preview} />
          </div>
        ) : (
          <div className="space-y-3 text-sm" role="status">
            <Outcome total={run.total} outcomes={run.outcomes} />
            {run.finished && actions.error !== null ? (
              <FdInlineError>{actions.error}</FdInlineError>
            ) : null}
          </div>
        )}
      </DialogPanel>
      <DialogFooter>
        {run?.finished ? (
          <DialogClose render={<Button size="sm" />}>
            <T>Done</T>
          </DialogClose>
        ) : run === null &&
          (preview === null || (preview.remove.length === 0 && preview.propose.length === 0)) ? (
          <DialogClose render={<Button size="sm" variant="outline" />}>
            <T>Close</T>
          </DialogClose>
        ) : (
          <>
            <DialogClose render={<Button size="sm" variant="outline" disabled={run !== null} />}>
              <T>Keep everything</T>
            </DialogClose>
            <Button
              size="sm"
              variant="destructive"
              disabled={
                run !== null ||
                preview === null ||
                choices.length === 0 ||
                !actions.allowed ||
                actions.pending !== null
              }
              onClick={() => {
                if (preview !== null) void confirm(preview, choices);
              }}
            >
              {gt`Delete ${{ count: choices.length }}`}
            </Button>
          </>
        )}
      </DialogFooter>
    </>
  );
}

function PullRequestNotice({ preview }: { preview: CleanupPreview }) {
  if (preview.pullRequests === "known") return null;
  return (
    <FdNotice>
      {preview.pullRequests === "unreadable" ? (
        <T>Open pull requests could not be read, so no branch is offered for deletion.</T>
      ) : (
        <T>
          This remote's open pull requests cannot be checked, so its branches are left out. Delete
          one from the list to confirm it yourself.
        </T>
      )}
    </FdNotice>
  );
}

function MergedGroups({
  preview,
  left,
  onToggle,
}: {
  preview: CleanupPreview;
  left: ReadonlySet<string>;
  onToggle: (key: string) => void;
}) {
  const gt = useGT();
  const remotes = [
    ...new Set(
      preview.remove.flatMap((target) =>
        target.kind === "branch" && target.remote !== null ? [target.remote] : [],
      ),
    ),
  ];
  const groups = [
    {
      id: "worktrees",
      title: gt`Worktrees`,
      rows: preview.remove.filter((target) => target.kind === "worktree"),
    },
    {
      id: "local",
      title: gt`Local branches`,
      rows: preview.remove.filter((target) => target.kind === "branch" && target.scope === "local"),
    },
    ...remotes.map((remote) => ({
      id: `remote:${remote}`,
      title: gt`Branches on ${{ remote }}`,
      rows: preview.remove.filter((target) => target.kind === "branch" && target.remote === remote),
    })),
  ].filter(({ rows }) => rows.length > 0);
  if (groups.length === 0) {
    return (
      <p className="text-muted-foreground">
        <T>
          Nothing merged into <Var>{preview.base}</Var> is left to delete.
        </T>
      </p>
    );
  }
  return (
    <>
      <p className="text-muted-foreground">
        <T>
          Merged into <Var>{preview.base}</Var>, and nothing uses them:
        </T>
      </p>
      {groups.map((group) => (
        <TargetGroup key={group.id} title={group.title} count={group.rows.length}>
          {(limit) =>
            group.rows
              .slice(0, limit)
              .map((target) => (
                <TargetRow
                  key={cleanupTargetKey(target)}
                  target={target}
                  checked={!left.has(cleanupTargetKey(target))}
                  onToggle={() => onToggle(cleanupTargetKey(target))}
                />
              ))
          }
        </TargetGroup>
      ))}
    </>
  );
}

function TargetGroup({
  title,
  count,
  children,
}: {
  title: string;
  count: number;
  children: (limit: number) => ReactNode;
}) {
  const [limit, setLimit] = useState(GROUP_ROWS);
  return (
    <section className="space-y-1">
      <h3 className="font-medium text-xs">
        {title} <span className="text-muted-foreground tabular-nums">{count}</span>
      </h3>
      <ul className="max-h-56 overflow-y-auto rounded-md border p-2">
        {children(limit)}
        {count > limit ? (
          <li>
            <Button size="xs" variant="ghost" onClick={() => setLimit(count)}>
              <T>
                Show all <Var>{count}</Var>
              </T>
            </Button>
          </li>
        ) : null}
      </ul>
    </section>
  );
}

function TargetRow({
  target,
  checked,
  detail,
  onToggle,
}: {
  target: CleanupTarget;
  checked: boolean;
  detail?: string;
  onToggle: () => void;
}) {
  return (
    <li>
      <label className="flex items-start gap-2 py-1 text-xs">
        <Checkbox checked={checked} aria-label={targetName(target)} onCheckedChange={onToggle} />
        <span className="min-w-0">
          <span className="break-all font-mono">{targetName(target)}</span>
          {detail === undefined ? null : (
            <span className="block text-muted-foreground">{detail}</span>
          )}
        </span>
      </label>
    </li>
  );
}

function Proposals({
  preview,
  added,
  onToggle,
}: {
  preview: CleanupPreview;
  added: ReadonlySet<string>;
  onToggle: (key: string) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  if (preview.propose.length === 0) return null;
  return (
    <div className="space-y-1">
      <p className="text-muted-foreground">
        <T>
          Left unmerged by ended deliveries. Check one to delete it too; its commits may be nowhere
          else.
        </T>
      </p>
      <TargetGroup title={gt`Unmerged leftovers`} count={preview.propose.length}>
        {(limit) =>
          preview.propose.slice(0, limit).map((proposal) => {
            const key = cleanupTargetKey(proposal.target);
            const where =
              proposal.target.kind === "branch" && proposal.target.remote !== null
                ? proposal.target.remote
                : gt({ context: "a branch or worktree on this machine" })`Here`;
            const reasons = proposal.keep
              .map((reason) => branchKeepReasonText(reason, messages))
              .filter((reason) => reason !== undefined);
            return (
              <TargetRow
                key={key}
                target={proposal.target}
                checked={added.has(key)}
                detail={[where, proposal.delivery, ...reasons, proposal.subject]
                  .filter((part) => part.length > 0)
                  .join(" · ")}
                onToggle={() => onToggle(key)}
              />
            );
          })
        }
      </TargetGroup>
    </div>
  );
}

function Kept({ preview }: { preview: CleanupPreview }) {
  const gt = useGT();
  const messages = useMessages();
  if (preview.kept.length === 0) return null;
  return (
    <p className="text-muted-foreground text-xs">
      {gt`Merged but kept: ${{
        reasons: preview.kept
          .map(({ reason, count }) => `${branchKeepReasonText(reason, messages)} (${count})`)
          .join(", "),
      }}.`}
    </p>
  );
}

function Outcome({ total, outcomes }: { total: number; outcomes: ReadonlyArray<CleanupOutcome> }) {
  const gt = useGT();
  const messages = useMessages();
  const removed = outcomes.filter(({ outcome }) => outcome === "removed").length;
  const others = outcomes.filter(({ outcome }) => outcome !== "removed");
  return (
    <>
      <p className="tabular-nums">{gt`Deleted ${{ removed }} of ${{ total }}.`}</p>
      {others.length === 0 ? null : (
        <ul className="max-h-56 space-y-1 overflow-y-auto rounded-md border p-2 text-xs">
          {others.map(({ target, outcome, reason }) => (
            <li key={cleanupTargetKey(target)}>
              <span className="break-all font-mono">{targetName(target)}</span>{" "}
              <span className="text-muted-foreground">
                {cleanupOutcomeText({ outcome, reason }, messages)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

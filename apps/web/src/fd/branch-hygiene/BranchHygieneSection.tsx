import {
  branchKeepReasonText,
  branchLabel,
  cleanupTargetKey,
  type CleanupChoice,
  type DeletedBranch,
  firmKeepReason,
} from "@t3tools/client-runtime/fd/branch-hygiene";
import type {
  BranchEntry,
  BranchListInput,
  BranchListResult,
  BranchUse,
  WorktreeEntry,
} from "@t3tools/contracts/fd/branch-hygiene";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { T, useGT, useMessages, Var } from "gt-react";
import { type ReactNode, useState } from "react";

import { useOptionalSettingsScope } from "../../components/settings/SettingsScopeContext";
import { SettingsRow, SettingsSection } from "../../components/settings/settingsLayout";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../../components/ui/alert-dialog";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { Toggle, ToggleGroup } from "../../components/ui/toggle-group";
import { useServerConfigs } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { FdEmpty, FdFailure, FdInlineError, FdSectionLoading } from "../states";
import { CleanupDialog } from "./CleanupDialog";
import { branchCountText, readOnlyText } from "./outcome";
import { branchHygieneEnvironment } from "./state";
import { type BranchProject, useBranchActions } from "./useBranchActions";

/** The section's id, which a link or a settings search opens the page at. */
const SECTION_ID = "worktree-branch-list";
const PAGE = 50;

type View = "local" | "remote" | "worktrees";
type Status = BranchListInput["status"];

/**
 * A project's branches and worktrees on Settings → Worktrees: what is there, what uses it, and
 * deleting it. It reads nothing until a project is chosen, and one page at a time after that.
 */
export function BranchHygieneSection() {
  const gt = useGT();
  const scope = useOptionalSettingsScope();
  const configs = useServerConfigs();
  const target = scope?.target ?? null;
  const serves = (environmentId: string | undefined) =>
    [...configs].some(
      ([id, config]) =>
        (environmentId === undefined || id === environmentId) &&
        config.environment.capabilities.branchHygiene === true,
    );
  if (!serves(target?.environmentId)) return null;
  if (target === null || target.projectId === null) {
    return (
      <SettingsSection id={SECTION_ID} title={gt`Branches and worktrees`}>
        <SettingsRow
          title={gt`Choose a project`}
          description={gt`Pick a project at the top of this page to list its branches and worktrees and to clean up merged ones.`}
        />
      </SettingsSection>
    );
  }
  return (
    <ProjectBranches
      key={`${target.environmentId}:${target.projectId}`}
      project={{ environmentId: target.environmentId, projectId: target.projectId }}
      environment={(scope?.targets.length ?? 0) > 1 ? target.label : null}
    />
  );
}

function ProjectBranches({
  project,
  environment,
}: {
  project: BranchProject;
  /** Named when the project is open on several, as only one is listed. */
  environment: string | null;
}) {
  const gt = useGT();
  const messages = useMessages();
  const actions = useBranchActions(project);
  const [view, setView] = useState<View>("local");
  const [remote, setRemote] = useState<string | undefined>(undefined);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<Status>("all");
  const [cleaning, setCleaning] = useState(false);
  const [confirming, setConfirming] = useState<Confirmation | null>(null);
  const input = (offset: number): BranchListInput => ({
    projectId: project.projectId,
    scope: view === "remote" ? "remote" : "local",
    ...(view === "remote" && remote !== undefined ? { remote } : {}),
    ...(search.trim().length === 0 ? {} : { query: search.trim() }),
    status,
    offset,
    limit: PAGE,
  });
  const first = useEnvironmentQuery(
    branchHygieneEnvironment.branches({ environmentId: project.environmentId, input: input(0) }),
  );
  const summary = first.data;
  const own = summary?.remotes.find(({ deletable }) => deletable)?.name;
  const shownRemote = remote ?? own ?? summary?.remotes[0]?.name;
  const blocked = !actions.allowed || actions.pending !== null;
  const readOnly = readOnlyText(actions.allowed, messages);

  return (
    <SettingsSection
      id={SECTION_ID}
      title={gt`Branches and worktrees`}
      headerAction={
        <div className="flex gap-2">
          <Button
            size="xs"
            variant="outline"
            disabled={blocked}
            onClick={() => void actions.fetch(view === "remote" ? shownRemote : undefined)}
          >
            {actions.pending === "fetch" ? gt`Fetching…` : gt`Fetch and prune`}
          </Button>
          <Button size="xs" disabled={blocked} onClick={() => setCleaning(true)}>
            <T>Clean up merged…</T>
          </Button>
        </div>
      }
    >
      <div className="space-y-3 p-3 sm:p-4">
        <div className="flex flex-wrap items-center gap-2">
          <ToggleGroup
            aria-label={gt`Branches or worktrees`}
            value={[view]}
            onValueChange={(next) => {
              const [chosen] = next;
              if (chosen !== undefined) setView(chosen as View);
            }}
          >
            <Toggle value="local">{gt({ context: "git branches on this machine" })`Local`}</Toggle>
            <Toggle value="remote">{gt({ context: "git branches on a remote" })`Remote`}</Toggle>
            <Toggle value="worktrees">{gt`Worktrees`}</Toggle>
          </ToggleGroup>
          {view === "remote" && (summary?.remotes.length ?? 0) > 1 ? (
            <div className="w-36">
              <Select
                value={shownRemote ?? null}
                onValueChange={(value) => setRemote(value ?? undefined)}
              >
                <SelectTrigger size="sm" aria-label={gt`Remote`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  {summary?.remotes.map(({ name }) => (
                    <SelectItem key={name} value={name}>
                      {name}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          ) : null}
          {view === "worktrees" ? null : (
            <>
              <div className="w-36">
                <StatusSelect status={status} onStatus={setStatus} />
              </div>
              <div className="min-w-40 flex-1">
                <Input
                  size="sm"
                  type="search"
                  aria-label={gt`Filter branches`}
                  placeholder={gt`Filter branches`}
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </div>
            </>
          )}
        </div>
        {readOnly === null ? null : <p className="text-muted-foreground text-xs">{readOnly}</p>}
        {actions.error === null || cleaning ? null : <FdInlineError>{actions.error}</FdInlineError>}
        {view === "worktrees" ? (
          <Worktrees project={project} disabled={blocked} onDelete={setConfirming} />
        ) : first.error !== null ? (
          <FdFailure message={first.error} onRetry={first.refresh} />
        ) : summary === null ? (
          <FdSectionLoading label={gt`Reading branches`} />
        ) : (
          <>
            <p className="text-muted-foreground text-xs tabular-nums">
              {environment === null ? null : <>{gt`On ${{ environment }}.`} </>}
              {status === "all" && search.trim().length === 0
                ? branchCountText(
                    { total: summary.total, merged: summary.mergedCount, base: summary.base },
                    messages,
                  )
                : gt`${{ total: summary.total }} match.`}
            </p>
            {summary.total === 0 ? (
              <FdEmpty
                title={gt`No branches match`}
                description={gt`Change the filter, or fetch to read the remote again.`}
              />
            ) : (
              <ul className="divide-y">
                <BranchRows page={summary} disabled={blocked} onDelete={setConfirming} />
                {summary.nextOffset === null ? null : (
                  <MoreBranches
                    key={JSON.stringify(input(0))}
                    project={project}
                    input={input}
                    offset={summary.nextOffset}
                    disabled={blocked}
                    onDelete={setConfirming}
                  />
                )}
              </ul>
            )}
          </>
        )}
        <Deleted
          deleted={actions.deleted}
          disabled={blocked}
          onRestore={(branch) => void actions.restore(branch)}
        />
      </div>
      <CleanupDialog
        project={project}
        actions={actions}
        open={cleaning}
        onOpenChange={setCleaning}
      />
      <ConfirmDelete
        confirmation={confirming}
        disabled={blocked}
        onClose={() => setConfirming(null)}
        onConfirm={(choice) => {
          setConfirming(null);
          void actions.removeOne(choice);
        }}
      />
    </SettingsSection>
  );
}

function StatusSelect({
  status,
  onStatus,
}: {
  status: Status;
  onStatus: (status: Status) => void;
}) {
  const gt = useGT();
  const choices = [
    { value: "all", label: gt({ context: "every git branch" })`All` },
    { value: "merged", label: gt({ context: "git branches" })`Merged` },
    { value: "unmerged", label: gt({ context: "git branches" })`Not merged` },
  ] as const;
  return (
    <Select
      value={status}
      onValueChange={(value) => {
        const choice = choices.find((entry) => entry.value === value);
        if (choice !== undefined) onStatus(choice.value);
      }}
    >
      <SelectTrigger size="sm" aria-label={gt`Merged or not`}>
        <SelectValue>{choices.find(({ value }) => value === status)?.label}</SelectValue>
      </SelectTrigger>
      <SelectPopup>
        {choices.map(({ value, label }) => (
          <SelectItem key={value} value={value}>
            {label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

interface RowsProps {
  disabled: boolean;
  onDelete: (confirmation: Confirmation) => void;
}

/** The next page once asked for, then the one after it. */
function MoreBranches({
  project,
  input,
  offset,
  ...rows
}: RowsProps & {
  project: BranchProject;
  input: (offset: number) => BranchListInput;
  offset: number;
}) {
  const gt = useGT();
  const [asked, setAsked] = useState(false);
  const page = useEnvironmentQuery(
    asked
      ? branchHygieneEnvironment.branches({
          environmentId: project.environmentId,
          input: input(offset),
        })
      : null,
  );
  if (page.error !== null) {
    return (
      <li className="py-2">
        <FdFailure message={page.error} onRetry={page.refresh} />
      </li>
    );
  }
  if (page.data === null) {
    return (
      <li className="py-2">
        <Button size="xs" variant="ghost" disabled={asked} onClick={() => setAsked(true)}>
          {asked ? gt`Reading branches` : gt`Show more`}
        </Button>
      </li>
    );
  }
  return (
    <>
      <BranchRows page={page.data} {...rows} />
      {page.data.nextOffset === null ? null : (
        <MoreBranches project={project} input={input} offset={page.data.nextOffset} {...rows} />
      )}
    </>
  );
}

function BranchRows({ page, disabled, onDelete }: RowsProps & { page: BranchListResult }) {
  return page.entries.map((entry) => (
    <BranchRow
      key={`${entry.repository ?? ""}:${entry.scope}:${entry.remote}:${entry.name}`}
      entry={entry}
      disabled={disabled}
      onDelete={onDelete}
    />
  ));
}

function BranchRow({
  entry,
  disabled,
  onDelete,
}: RowsProps & {
  entry: BranchEntry;
}) {
  const gt = useGT();
  const messages = useMessages();
  const position =
    entry.ahead === null || entry.behind === null
      ? undefined
      : gt`${{ ahead: entry.ahead }} ahead, ${{ behind: entry.behind }} behind`;
  return (
    <HygieneRow
      name={branchLabel(entry)}
      merged={entry.merged}
      facts={[
        position,
        entry.unpushed ? gt`not on any remote` : undefined,
        entry.committedAt === null
          ? undefined
          : formatRelativeTimeLabel(entry.committedAt, messages),
        entry.subject,
      ]}
      uses={entry.uses}
      keep={entry.keep}
      disabled={disabled}
      onDelete={() =>
        onDelete({
          choice: {
            target: {
              kind: "branch",
              ...(entry.repository === undefined ? {} : { repository: entry.repository }),
              scope: entry.scope,
              remote: entry.remote,
              name: entry.name,
              sha: entry.sha,
            },
            confirmed: entry.keep,
          },
        })
      }
    />
  );
}

function Worktrees({ project, disabled, onDelete }: RowsProps & { project: BranchProject }) {
  const gt = useGT();
  const query = useEnvironmentQuery(
    branchHygieneEnvironment.worktrees({
      environmentId: project.environmentId,
      input: { projectId: project.projectId },
    }),
  );
  if (query.error !== null) return <FdFailure message={query.error} onRetry={query.refresh} />;
  if (query.data === null) return <FdSectionLoading label={gt`Reading worktrees`} />;
  return (
    <ul className="divide-y">
      {query.data.worktrees.map((worktree) => (
        <WorktreeRow
          key={worktree.path}
          worktree={worktree}
          disabled={disabled}
          onDelete={onDelete}
        />
      ))}
    </ul>
  );
}

function WorktreeRow({
  worktree,
  disabled,
  onDelete,
}: RowsProps & {
  worktree: WorktreeEntry;
}) {
  const gt = useGT();
  const states = {
    clean: gt({ context: "state of a git worktree" })`clean`,
    dirty: gt({ context: "state of a git worktree" })`uncommitted changes`,
    half_removed: gt({ context: "state of a git worktree" })`partly removed`,
    missing: gt({ context: "state of a git worktree" })`folder is gone`,
    unreadable: gt({ context: "state of a git worktree" })`could not be read`,
  } as const;
  return (
    <HygieneRow
      name={worktree.path}
      merged={worktree.merged}
      facts={[
        worktree.main ? gt`project folder` : undefined,
        worktree.branch ?? gt`no branch`,
        states[worktree.state],
      ]}
      uses={worktree.uses}
      keep={worktree.keep}
      disabled={disabled}
      onDelete={() =>
        onDelete({
          choice: {
            target: {
              kind: "worktree",
              ...(worktree.repository === undefined ? {} : { repository: worktree.repository }),
              path: worktree.path,
              branch: worktree.branch,
              sha: worktree.sha,
            },
            confirmed: worktree.keep,
          },
        })
      }
    />
  );
}

/** One branch or worktree: what it is, what uses it, and Delete or why it stays. */
function HygieneRow({
  name,
  merged,
  facts,
  uses,
  keep,
  disabled,
  onDelete,
}: {
  name: string;
  merged: boolean;
  facts: ReadonlyArray<string | undefined>;
  uses: ReadonlyArray<BranchUse>;
  keep: BranchEntry["keep"];
  disabled: boolean;
  onDelete: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const firm = firmKeepReason(keep);
  const kinds = {
    worktree: gt({ context: "what uses a git branch" })`worktree`,
    thread: gt({ context: "what uses a git branch" })`thread`,
    delivery: gt({ context: "what uses a git branch" })`delivery`,
    pull_request: gt({ context: "what uses a git branch" })`pull request`,
  } as const;
  return (
    <li className="flex items-start justify-between gap-3 py-2 text-xs">
      <div className="min-w-0 space-y-0.5">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="break-all font-mono">{name}</span>
          {merged ? (
            <Badge size="sm" variant="secondary">
              <T context="git branch">Merged</T>
            </Badge>
          ) : null}
        </p>
        <p className="wrap-anywhere text-muted-foreground">
          {facts.filter((fact) => fact !== undefined && fact.length > 0).join(" · ")}
        </p>
        {uses.length === 0 ? null : (
          <p className="wrap-anywhere text-muted-foreground">
            {gt`Used by ${{
              uses: uses.map(({ kind, label }) => `${kinds[kind]} ${label}`).join(", "),
            }}`}
          </p>
        )}
      </div>
      {firm === undefined ? (
        <Button
          size="xs"
          variant="ghost"
          disabled={disabled}
          aria-label={gt`Delete ${{ name }}`}
          onClick={onDelete}
        >
          <T>Delete</T>
        </Button>
      ) : (
        <span className="max-w-2/5 shrink-0 text-end text-muted-foreground">
          {gt`Stays: ${{ reason: branchKeepReasonText(firm, messages) ?? "" }}`}
        </span>
      )}
    </li>
  );
}

interface Confirmation {
  readonly choice: CleanupChoice;
}

/** What one deletion takes and what it may lose, before anything goes. */
function ConfirmDelete({
  confirmation,
  disabled,
  onClose,
  onConfirm,
}: {
  confirmation: Confirmation | null;
  disabled: boolean;
  onClose: () => void;
  onConfirm: (choice: CleanupChoice) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const choice = confirmation?.choice;
  const target = choice?.target;
  const commit = target?.sha.slice(0, 10) ?? "";
  const title =
    target === undefined
      ? ""
      : target.kind === "worktree"
        ? gt`Remove this worktree?`
        : target.remote === null
          ? gt`Delete the local branch?`
          : gt`Delete the branch on ${{ remote: target.remote }}?`;
  const effect =
    target === undefined
      ? ""
      : target.kind === "worktree"
        ? gt`Its folder and everything Git ignores in it, such as build output, are deleted. Its branch stays.`
        : gt`It ends at ${{ commit }}. You can restore it from this page until you reload the app.`;
  const reasons = (choice?.confirmed ?? [])
    .map((reason) => branchKeepReasonText(reason, messages))
    .filter((reason) => reason !== undefined);
  return (
    <AlertDialog
      open={confirmation !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>
            <span className="block break-all font-mono">
              {target === undefined
                ? ""
                : target.kind === "worktree"
                  ? target.path
                  : branchLabel(target)}
            </span>
            <span className="mt-2 block">{effect}</span>
            {reasons.length === 0 ? null : (
              <span className="mt-2 block text-destructive">
                {gt`Check first: ${{ reasons: reasons.join(", ") }}.`}
              </span>
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button size="sm" variant="outline" />}>
            <T>Keep it</T>
          </AlertDialogClose>
          <Button
            size="sm"
            variant="destructive"
            disabled={disabled}
            onClick={() => {
              if (choice !== undefined) onConfirm(choice);
            }}
          >
            <T>Delete</T>
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

/** What this client deleted since it loaded, each with its commit and the way back. */
function Deleted({
  deleted,
  disabled,
  onRestore,
}: {
  deleted: ReadonlyArray<DeletedBranch>;
  disabled: boolean;
  onRestore: (branch: DeletedBranch) => void;
}) {
  const gt = useGT();
  if (deleted.length === 0) return null;
  return (
    <Group title={<T>Deleted since the app loaded</T>}>
      {deleted.map((branch) => (
        <li
          key={cleanupTargetKey({ kind: "branch", ...branch })}
          className="flex items-center justify-between gap-3 py-1"
        >
          <span className="min-w-0 break-all">
            <span className="font-mono">{branchLabel(branch)}</span>{" "}
            <span className="text-muted-foreground">
              <Var>
                {branch.remote ?? gt({ context: "a branch or worktree on this machine" })`Here`}
              </Var>
              {" · "}
              <span className="select-all font-mono">{branch.sha.slice(0, 10)}</span>
            </span>
          </span>
          <Button
            size="xs"
            variant="ghost"
            disabled={disabled}
            aria-label={gt`Restore ${{ name: branch.name }}`}
            onClick={() => onRestore(branch)}
          >
            <T>Restore</T>
          </Button>
        </li>
      ))}
    </Group>
  );
}

function Group({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <div className="space-y-1 border-t pt-3 text-xs">
      <h3 className="font-medium">{title}</h3>
      <ul className="max-h-64 overflow-y-auto">{children}</ul>
    </div>
  );
}

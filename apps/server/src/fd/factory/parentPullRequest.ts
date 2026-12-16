import type { FactoryBranchSettings } from "@t3tools/contracts/fd/factory";
import type {
  WorkItemDetail,
  WorkItemRef,
  WorkItemSummary,
} from "@t3tools/contracts/fd/work-management";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as SourceControlProviderRegistry from "../../sourceControl/SourceControlProviderRegistry.ts";
import { sourceControlDefinitions } from "../../sourceControl/sourceControlDefinitions.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import { STATUS_UPSTREAM_REFRESH_ENV } from "../../vcs/GitVcsDriverCore.ts";
import type { WorkActor, WorkService } from "../work-management/index.ts";
import { parentBranchName } from "./git/startBase.ts";

type Work = Pick<
  WorkService.WorkService["Service"],
  "getItem" | "listItems" | "refresh" | "addComment" | "findComment"
>;

interface PullRequestLink {
  readonly number: number;
  readonly url: string;
}

/** What the step did, for its caller's log and its tests. */
export type ParentPullRequestOutcome =
  | { readonly type: "skipped"; readonly reason: string }
  | { readonly type: "opened"; readonly pullRequest: PullRequestLink | null }
  | { readonly type: "already_open"; readonly pullRequest: PullRequestLink }
  | { readonly type: "failed"; readonly reason: string };

/** A failure to open, with the words its Work note says it in. */
class OpenFailure extends Schema.TaggedError<OpenFailure>()("FactoryParentPullRequestOpenFailure", {
  reason: Schema.String,
}) {}
const isOpenFailure = Schema.is(OpenFailure);

const failureText = (cause: Cause.Cause<unknown>) => {
  const error = Cause.squash(cause);
  if (typeof error === "object" && error !== null) {
    if ("detail" in error && typeof error.detail === "string") return error.detail;
    if ("message" in error && typeof error.message === "string" && error.message.length > 0) {
      return error.message;
    }
  }
  return "The request failed.";
};

const repositoryOfUrl = (url: string) =>
  sourceControlDefinitions.parseChangeRequestUrl(url)?.link.repository.toLowerCase() ?? null;

const renderParentPullRequestBody = (input: {
  readonly parent: Pick<WorkItemDetail, "key" | "title" | "url" | "parent">;
  readonly children: ReadonlyArray<{
    readonly item: Pick<WorkItemSummary, "key" | "title">;
    readonly pullRequest: PullRequestLink | undefined;
  }>;
}) => {
  const { parent } = input;
  const lines = [
    `Merges the work of ${parent.url === null ? parent.key : `[${parent.key}](${parent.url})`}: ${parent.title}.`,
    "",
    "Merged into this branch:",
    "",
    ...input.children.map(({ item, pullRequest }) =>
      pullRequest === undefined
        ? `- ${item.key}: ${item.title} (closed without a Factory pull request)`
        : `- ${item.key}: ${item.title} (#${pullRequest.number}, ${pullRequest.url})`,
    ),
  ];
  if (parent.parent !== null) {
    lines.push(
      "",
      `Merged through Factory's close-out, this can open the pull request of ${parent.key}'s own parent once all of that parent's children are done. Merged by hand, nothing more opens.`,
    );
  }
  return lines.join("\n");
};

/**
 * Once every child of the item's parent is done and the parent's branch has commits its recorded
 * base lacks, opens one pull request from it into that base and links it in a note on the parent.
 * A failure after the parent is read becomes a note on it; only reading the child fails this.
 */
export const openParentPullRequest = Effect.fn("FactoryParentPullRequest.open")(function* (input: {
  /** The project's checkout, where the parent's branch was made and its base recorded. */
  readonly cwd: string;
  readonly child: WorkItemRef;
  /** The repository the child's pull request went to; nothing opens anywhere else. */
  readonly childPullRequestUrl: string | null;
  /** The project checkout's repository, as `owner/name`, when it can be told. */
  readonly projectRepository: string | null;
  readonly branches: Pick<FactoryBranchSettings, "parentBranchPattern" | "parentPullRequestDraft">;
  readonly work: Work;
  readonly actor: WorkActor;
  /** Tells a Work note apart from another delivery's, so a repeat writes it once. */
  readonly noteKey: string;
  /** The pull request a child merged through, when Factory delivered it. */
  readonly pullRequestOf: (ref: WorkItemRef) => Effect.Effect<PullRequestLink | undefined>;
}) {
  const { cwd, work, actor } = input;
  const skipped = (reason: string) => ({ type: "skipped", reason }) as const;

  const child = yield* work.getItem(actor, { ref: input.child });
  if (child.parent === null) return skipped("The item has no parent.");
  const parentRef: WorkItemRef = { sourceId: input.child.sourceId, itemId: child.parent };

  const note = (body: string, clientRequestId?: string) =>
    work
      .addComment(actor, {
        ref: parentRef,
        body,
        ...(clientRequestId === undefined ? {} : { clientRequestId }),
      })
      .pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("factory could not write a note on a parent item", cause),
        ),
      );
  /** Links the pull request on the parent once: a repeat finds the note by its URL. */
  const linkNote = (pullRequest: PullRequestLink) =>
    work.findComment(actor, { ref: parentRef, text: pullRequest.url }).pipe(
      Effect.flatMap((found) =>
        Option.isSome(found)
          ? Effect.void
          : note(
              `All this item's children are done; pull request #${pullRequest.number} merges its branch: ${pullRequest.url}`,
            ),
      ),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning("factory could not link a parent's pull request", cause),
      ),
    );

  const attempt = Effect.gen(function* () {
    const parent = yield* work.getItem(actor, { ref: parentRef });
    // The child was just set done; the listing must read the source as it is now.
    yield* work.refresh(actor, { sourceId: parentRef.sourceId });
    const children: Array<WorkItemSummary> = [];
    let cursor: string | undefined;
    do {
      const page = yield* work.listItems(actor, {
        sourceId: parentRef.sourceId,
        parent: parentRef.itemId,
        limit: 100,
        ...(cursor === undefined ? {} : { cursor }),
      });
      children.push(...page.items);
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    if (
      children.length === 0 ||
      children.some(({ status, invalid }) => status !== "done" || invalid !== null)
    ) {
      return skipped("Not every child of the parent is done.");
    }

    const childRepository =
      input.childPullRequestUrl === null ? null : repositoryOfUrl(input.childPullRequestUrl);
    if (
      childRepository !== null &&
      input.projectRepository !== null &&
      childRepository !== input.projectRepository.toLowerCase()
    ) {
      return skipped("The project's remote is not the one the child's pull request went to.");
    }

    const branch = parentBranchName(input.branches.parentBranchPattern, parent);
    const git = yield* GitVcsDriver.GitVcsDriver;
    const run = (operation: string, args: ReadonlyArray<string>, timeoutMs = 30_000) =>
      git
        .execute({
          operation,
          cwd,
          args,
          allowNonZeroExit: true,
          timeoutMs,
          env: STATUS_UPSTREAM_REFRESH_ENV,
        })
        .pipe(
          Effect.mapError(
            (error) =>
              new OpenFailure({ reason: `Git could not read branch ${branch}: ${error.detail}` }),
          ),
        );
    const remotes = yield* run("FactoryParentPullRequest.remotes", ["remote"]);
    const names = remotes.exitCode === 0 ? remotes.stdout.split("\n").filter(Boolean) : [];
    const remote = names.includes("origin") ? "origin" : names[0];
    if (remote === undefined)
      return yield* new OpenFailure({ reason: "The project has no Git remote." });
    const listed = yield* run(
      "FactoryParentPullRequest.listRemote",
      ["ls-remote", "--heads", "--", remote, `refs/heads/${branch}`],
      120_000,
    );
    if (listed.exitCode !== 0) {
      return yield* new OpenFailure({
        reason: `Branch ${branch} could not be read on remote ${remote}.`,
      });
    }
    if (!listed.stdout.split("\n").some((line) => line.endsWith(`\trefs/heads/${branch}`))) {
      return skipped(`Branch ${branch} is not on remote ${remote}.`);
    }
    const recorded = yield* run("FactoryParentPullRequest.base", [
      "config",
      "--get",
      `branch.${branch}.t3-merge-base`,
    ]);
    const base = recorded.exitCode === 0 ? recorded.stdout.trim() : "";
    if (base.length === 0) {
      return yield* new OpenFailure({
        reason: `Branch ${branch} has no recorded base to merge into.`,
      });
    }
    const tracking = (name: string) => `refs/remotes/${remote}/${name}`;
    const fetched = yield* run(
      "FactoryParentPullRequest.fetch",
      [
        "fetch",
        "--quiet",
        "--no-tags",
        "--",
        remote,
        `+refs/heads/${branch}:${tracking(branch)}`,
        `+refs/heads/${base}:${tracking(base)}`,
      ],
      120_000,
    );
    if (fetched.exitCode !== 0) {
      return yield* new OpenFailure({
        reason: `Branches ${branch} and ${base} could not be fetched from remote ${remote}.`,
      });
    }
    const ahead = yield* run("FactoryParentPullRequest.ahead", [
      "rev-list",
      "--count",
      `${tracking(base)}..${tracking(branch)}`,
    ]);
    if (ahead.exitCode !== 0) {
      return yield* new OpenFailure({
        reason: `Branch ${branch} could not be compared with ${base}.`,
      });
    }
    if (Number(ahead.stdout.trim()) === 0) {
      return skipped(`Branch ${branch} has no commits ${base} lacks.`);
    }

    const hosts = yield* Effect.serviceOption(
      SourceControlProviderRegistry.SourceControlProviderRegistry,
    );
    if (Option.isNone(hosts)) {
      return yield* new OpenFailure({
        reason: "No source control host is set up for the project.",
      });
    }
    const provider = yield* hosts.value.resolve({ cwd });
    const openFromBranch = provider
      .listChangeRequests({ cwd, headSelector: branch, state: "open" })
      .pipe(
        Effect.map((listed) =>
          listed
            .filter((pr) => pr.headRefName === branch)
            .map(({ number, url }) => ({ number, url }))
            .at(0),
        ),
      );
    const existing = yield* openFromBranch;
    if (existing !== undefined) {
      yield* linkNote(existing);
      return { type: "already_open", pullRequest: existing } as const;
    }

    const body = renderParentPullRequestBody({
      parent,
      children: yield* Effect.forEach(children, (item) =>
        input.pullRequestOf(item.ref).pipe(Effect.map((pullRequest) => ({ item, pullRequest }))),
      ),
    });
    const fileSystem = yield* FileSystem.FileSystem;
    const bodyFile = yield* fileSystem.makeTempFile({ prefix: "t3code-parent-pr-body-" });
    yield* fileSystem.writeFileString(bodyFile, body);
    yield* provider
      .createChangeRequest({
        cwd,
        baseRefName: base,
        headSelector: branch,
        title: `${parent.key}: ${parent.title}`,
        bodyFile,
        ...(input.branches.parentPullRequestDraft ? { draft: true } : {}),
      })
      .pipe(Effect.ensuring(fileSystem.remove(bodyFile).pipe(Effect.ignore)));
    // It is open by now: a lookup that fails only loses the link.
    const opened = yield* openFromBranch.pipe(Effect.orElseSucceed(() => undefined));
    if (opened === undefined) {
      yield* note(
        `Factory opened a pull request from branch ${branch} into ${base}, now that all this item's children are done.`,
        `${input.noteKey}:parent-pull-request`,
      );
    } else {
      yield* linkNote(opened);
    }
    return { type: "opened", pullRequest: opened ?? null } as const;
  });

  return yield* attempt.pipe(
    Effect.catchCause((cause) => {
      if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt;
      const failure = Cause.squash(cause);
      const reason = isOpenFailure(failure) ? failure.reason : failureText(cause);
      return Effect.logWarning("factory could not open a parent's pull request", cause).pipe(
        Effect.andThen(
          note(
            `Factory could not open the pull request for this item's branch now that all its children are done: ${reason}`,
            `${input.noteKey}:parent-pull-request-failed`,
          ),
        ),
        Effect.as({ type: "failed", reason } as const),
      );
    }),
  );
});

import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { PullRequestKnowledge } from "@t3tools/contracts/fd/branch-hygiene";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as PullRequestService from "../../pullRequest/PullRequestService.ts";

/** The host's listing limit; a longer list cannot show that a branch has no open pull request. */
const OPEN_PULL_REQUESTS_MAX = 500;

export interface OpenPullRequest {
  readonly title: string;
  readonly url: string;
  readonly head: string;
  readonly base: string;
}

export interface OpenPullRequestsRead {
  readonly knowledge: PullRequestKnowledge;
  readonly open: ReadonlyArray<OpenPullRequest>;
}

/** A project's open pull requests. Never fails: a list it could not read in full says so. */
export class OpenPullRequests extends Context.Service<
  OpenPullRequests,
  {
    /** `fresh` asks the host again, as a deletion must. */
    readonly read: (
      projectId: ProjectId,
      options: { readonly fresh: boolean },
    ) => Effect.Effect<OpenPullRequestsRead>;
  }
>()("t3/fd/branch-hygiene/OpenPullRequests") {}

const make = Effect.gen(function* () {
  const pullRequests = yield* PullRequestService.PullRequestService;
  const unreadable: OpenPullRequestsRead = { knowledge: "unreadable", open: [] };
  return OpenPullRequests.of({
    read: Effect.fn("OpenPullRequests.read")(
      function* (projectId, { fresh }) {
        if (!(yield* pullRequests.servesProject(projectId))) {
          return { knowledge: "unsupported", open: [] } as const;
        }
        if (fresh) yield* pullRequests.invalidate({}, { notifyReaders: false });
        const listed = yield* pullRequests.list({
          state: "open",
          projectId,
          limit: OPEN_PULL_REQUESTS_MAX,
        });
        const whole =
          !listed.truncated &&
          listed.errors.length === 0 &&
          listed.providers.length > 0 &&
          listed.providers.every(({ configured }) => configured);
        return {
          knowledge: whole ? ("known" as const) : ("unreadable" as const),
          open: listed.entries.map((entry) => ({
            title: `#${entry.number} ${entry.title}`,
            url: entry.url,
            head: entry.headBranch,
            base: entry.baseBranch,
          })),
        };
      },
      Effect.catch((error) =>
        Effect.logWarning("could not read a project's open pull requests", {
          error: error._tag,
        }).pipe(Effect.as(unreadable)),
      ),
    ),
  });
});

export const layer = Layer.effect(OpenPullRequests, make);

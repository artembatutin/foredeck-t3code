import { sourceControlDefinitions } from "../../sourceControl/sourceControlDefinitions.ts";

interface ListedRepository {
  readonly host: string;
  readonly repository: string;
}

/**
 * A list search that is the web link of a change request reads as that request's number, in its
 * own repository only. A link to a repository that is not listed matches none of them.
 */
export function changeRequestLinkSearch<Repository extends ListedRepository>(
  query: string | undefined,
  repositories: ReadonlyArray<Repository>,
): { readonly query: string; readonly repositories: ReadonlyArray<Repository> } | null {
  const link = sourceControlDefinitions.parseChangeRequestUrl(query?.trim() ?? "")?.link;
  if (link === undefined) return null;
  const host = link.host.toLowerCase();
  const repository = link.repository.toLowerCase();
  return {
    query: String(link.number),
    repositories: repositories.filter(
      (listed) =>
        listed.host.toLowerCase() === host && listed.repository.toLowerCase() === repository,
    ),
  };
}

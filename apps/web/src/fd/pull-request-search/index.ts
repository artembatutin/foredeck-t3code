import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";

/**
 * Whether `entry` is the change request a pasted web link names, or null when `query` is no
 * change request link and is matched as text instead.
 */
export function matchesChangeRequestLink(
  entry: { readonly host: string; readonly repository: string; readonly number: number },
  query: string,
): boolean | null {
  const link = sourceControlClients.parseChangeRequestUrl(query.trim())?.link;
  if (link === undefined) return null;
  return (
    entry.number === link.number &&
    entry.host.toLowerCase() === link.host.toLowerCase() &&
    entry.repository.toLowerCase() === link.repository.toLowerCase()
  );
}

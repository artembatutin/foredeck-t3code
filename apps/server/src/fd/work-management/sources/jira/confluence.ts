import * as Schema from "effect/Schema";

import type { WorkSourceDocument } from "../WorkSourceAdapter.ts";

/**
 * The Confluence pages of the Jira site that an issue names, from its remote links and the links
 * in its description. Only pages on the site's own origin under `/wiki/` count; the server reads
 * them through the source's own credential.
 */

const DOCUMENTS_MAX = 20;

const OptionalText = Schema.optional(Schema.NullOr(Schema.String));

export const RemoteLinksResponse = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      object: Schema.optional(
        Schema.NullOr(Schema.Struct({ url: OptionalText, title: OptionalText })),
      ),
    }),
  ),
);

export const PageResponse = Schema.fromJsonString(
  Schema.Struct({
    title: Schema.String,
    body: Schema.optional(
      Schema.Struct({
        atlas_doc_format: Schema.optional(Schema.Struct({ value: Schema.String })),
      }),
    ),
  }),
);

/** The URL when it is a Confluence URL of the site: same origin, under `/wiki/`. */
export const confluenceUrl = (siteOrigin: string, raw: string): URL | undefined => {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return undefined;
  }
  return url.origin === siteOrigin && url.pathname.startsWith("/wiki/") ? url : undefined;
};

/**
 * The page id a page URL names: its `/pages/<id>` segment, or the `pageId` of the
 * `viewpage.action` links Jira's Confluence integration writes. Short links name none.
 */
export const pageIdOf = (url: URL): string | undefined => {
  const segment = /\/pages\/(\d+)(?:\/|$)/.exec(url.pathname)?.[1];
  if (segment !== undefined) return segment;
  const query = url.searchParams.get("pageId");
  return url.pathname.endsWith("/viewpage.action") && query !== null && /^\d+$/.test(query)
    ? query
    : undefined;
};

/** A page's title from its URL slug, for a link that carries no title of its own. */
const titleFromUrl = (url: URL): string => {
  const slug = /\/pages\/\d+\/([^/]+)/.exec(url.pathname)?.[1];
  if (slug === undefined) return url.href;
  try {
    return decodeURIComponent(slug.replace(/\+/g, " "));
  } catch {
    return url.href;
  }
};

interface Candidate {
  readonly url: string;
  readonly title?: string | null | undefined;
}

/** Link marks and smart-link cards in an ADF description, in document order. */
const descriptionLinks = (node: unknown, out: Array<Candidate> = []): Array<Candidate> => {
  if (typeof node !== "object" || node === null) return out;
  const { type, text, attrs, marks, content } = node as {
    readonly type?: unknown;
    readonly text?: unknown;
    readonly attrs?: { readonly url?: unknown } | null;
    readonly marks?: unknown;
    readonly content?: unknown;
  };
  if (Array.isArray(marks)) {
    for (const mark of marks as ReadonlyArray<{ type?: unknown; attrs?: { href?: unknown } }>) {
      if (mark?.type === "link" && typeof mark.attrs?.href === "string") {
        out.push({ url: mark.attrs.href, title: typeof text === "string" ? text : undefined });
      }
    }
  }
  if (
    (type === "inlineCard" || type === "blockCard" || type === "embedCard") &&
    typeof attrs?.url === "string"
  ) {
    out.push({ url: attrs.url });
  }
  if (Array.isArray(content)) for (const child of content) descriptionLinks(child, out);
  return out;
};

const keyOf = (url: URL) => {
  const pageId = pageIdOf(url);
  if (pageId !== undefined) return `page:${pageId}`;
  const bare = new URL(url.href);
  bare.hash = "";
  return bare.href;
};

/**
 * The site's Confluence pages among the candidates, once each by page id (else by URL), the
 * earlier candidate winning.
 */
const collect = (
  siteOrigin: string,
  candidates: ReadonlyArray<Candidate>,
  of: WorkSourceDocument["of"],
  seen: Set<string>,
): Array<WorkSourceDocument> => {
  const out: Array<WorkSourceDocument> = [];
  for (const candidate of candidates) {
    const url = confluenceUrl(siteOrigin, candidate.url);
    if (url === undefined) continue;
    const key = keyOf(url);
    if (seen.has(key)) continue;
    seen.add(key);
    const title = candidate.title?.trim();
    out.push({
      title: title === undefined || title.length === 0 ? titleFromUrl(url) : title,
      url: url.href,
      ...(of === undefined ? {} : { of }),
    });
  }
  return out;
};

export interface IssueLinks {
  readonly remoteLinks: typeof RemoteLinksResponse.Type;
  readonly description: unknown;
}

const candidatesOf = (links: IssueLinks): Array<Candidate> => [
  ...links.remoteLinks.flatMap((link) =>
    typeof link.object?.url === "string"
      ? [{ url: link.object.url, title: link.object.title }]
      : [],
  ),
  ...descriptionLinks(links.description),
];

/** The issue's pages, then its parent's not already listed, at most `DOCUMENTS_MAX` in all. */
export const documentsOf = (
  siteOrigin: string,
  own: IssueLinks,
  parent?: IssueLinks,
): ReadonlyArray<WorkSourceDocument> => {
  const seen = new Set<string>();
  return [
    ...collect(siteOrigin, candidatesOf(own), undefined, seen),
    ...(parent === undefined ? [] : collect(siteOrigin, candidatesOf(parent), "parent", seen)),
  ].slice(0, DOCUMENTS_MAX);
};

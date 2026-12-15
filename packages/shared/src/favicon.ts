import { isPrivateNetworkHost } from "./hostClassification.ts";

// Fork: only local or private hosts get a favicon request, so no public site or favicon service learns which links appear.
function localHttpUrl(rawUrl: string | null | undefined): URL | null {
  if (!rawUrl || rawUrl.length > 4096) return null;
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.hostname && isPrivateNetworkHost(url.hostname) ? url : null;
  } catch {
    return null;
  }
}

function faviconUrlForPage(rawUrl: string | null | undefined): string | null {
  const pageUrl = localHttpUrl(rawUrl);
  return pageUrl ? new URL("/favicon.ico", pageUrl.origin).href : null;
}

/** Accepts image URLs supplied by a trusted provider event. */
function explicitFaviconUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl || rawUrl.length > 4096) return null;
  if (rawUrl.startsWith("data:")) {
    try {
      return new URL(rawUrl).href;
    } catch {
      return null;
    }
  }
  return localHttpUrl(rawUrl)?.href ?? null;
}

export function toolActivityFaviconUrl(
  icon: {
    readonly pageUrl: string;
    readonly faviconUrl?: string | undefined;
    readonly faviconUrlDark?: string | undefined;
  },
  appearance: "light" | "dark",
  _size = 32,
): string | null {
  if (appearance === "dark") {
    return (
      explicitFaviconUrl(icon.faviconUrlDark) ??
      explicitFaviconUrl(icon.faviconUrl) ??
      faviconUrlForPage(icon.pageUrl)
    );
  }
  return explicitFaviconUrl(icon.faviconUrl) ?? faviconUrlForPage(icon.pageUrl);
}

/** Fork: link icons stay generic; only the preview's own captured favicon is shown. */
export function faviconUrlForOrigin(_rawUrl: string | null | undefined, _size = 32): string | null {
  return null;
}

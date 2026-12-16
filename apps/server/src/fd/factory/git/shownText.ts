const SHOWN_TEXT_LIMIT = 240;

const SECRET_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  // A URL's user-info: `https://user:token@host` keeps `https://host`.
  [/([a-z][a-z0-9+.-]*:\/\/)[^/\s@'"]+@/gi, "$1"],
  [/\b(bearer|basic|token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [redacted]"],
  [
    /\b(token|access_token|password|passwd|secret|api[_-]?key|authorization)\s*[=:]\s*[^\s,;'"]+/gi,
    "$1=[redacted]",
  ],
  [/\b(?:gh[pousr]_|github_pat_|glpat-|xox[abpr]-)[A-Za-z0-9_-]{8,}/g, "[redacted]"],
];

/** The text with credentials and URLs' user-info removed, its lines kept. */
export const withoutSecrets = (text: string): string => {
  let shown = text;
  for (const [pattern, replacement] of SECRET_PATTERNS) shown = shown.replace(pattern, replacement);
  return shown;
};

/**
 * Text from git, a host or a source, made fit for a block's detail: one line, credentials and
 * URLs' user-info removed, cut to a sentence's length.
 */
export const shownText = (text: string): string => {
  const line = withoutSecrets(text.replace(/\s+/g, " ").trim());
  return line.length > SHOWN_TEXT_LIMIT ? `${line.slice(0, SHOWN_TEXT_LIMIT - 1)}…` : line;
};

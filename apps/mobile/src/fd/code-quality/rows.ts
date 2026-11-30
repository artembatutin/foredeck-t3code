import type { CodeQualityFileAnnotations } from "@t3tools/contracts/fd/code-quality";

import type { NativeReviewDiffRow } from "../../features/diffs/nativeReviewDiffSurface";
import type { NativeReviewDiffData } from "../../features/review/nativeReviewDiffAdapter";

/** Marks a row as SonarQube's, so a tap on it opens nothing: the row is read-only. */
export const CODE_QUALITY_ROW_PREFIX = "sonarqube:";

const words = (value: string) => value.toLowerCase().replaceAll("_", " ");

/**
 * The diff with each open SonarQube issue as a read-only comment row under its line. SonarQube
 * reports lines of the pull request's head, so rows go under new-side lines; an issue on a line
 * the diff does not show, or on no line, goes under its file's header. Coverage is not drawn:
 * the native diff has no gutter marks and a row per uncovered line would bury the code.
 */
export function withCodeQualityRows(
  data: NativeReviewDiffData,
  files: ReadonlyArray<CodeQualityFileAnnotations>,
): NativeReviewDiffData {
  const byPath = new Map(files.map((file) => [file.path, file] as const));
  if (byPath.size === 0) return data;
  const paths = new Map(data.files.map((file) => [file.id, file.path]));
  const pathOf = (row: NativeReviewDiffRow) =>
    row.filePath ?? (row.fileId ? paths.get(row.fileId) : undefined);
  const shown = new Set<string>();
  for (const row of data.rows) {
    const path = pathOf(row);
    if (row.kind === "line" && path && row.newLineNumber)
      shown.add(`${path}\0${row.newLineNumber}`);
  }
  const under = (row: NativeReviewDiffRow): ReadonlyArray<NativeReviewDiffRow> => {
    const path = pathOf(row);
    const file = path === undefined ? undefined : byPath.get(path);
    if (file === undefined || (row.kind !== "file" && row.kind !== "line")) return [];
    return file.issues
      .filter((issue) => {
        if (issue.status !== "open") return false;
        const line = issue.endLine ?? issue.line;
        const placed = line !== null && shown.has(`${path}\0${line}`);
        return row.kind === "file" ? !placed : placed && row.newLineNumber === line;
      })
      .map((issue) => ({
        kind: "comment" as const,
        id: `${CODE_QUALITY_ROW_PREFIX}${issue.key}`,
        fileId: row.fileId,
        filePath: path,
        commentText: [
          `SonarQube · ${
            issue.impacts
              .map((impact) => `${words(impact.softwareQuality)}: ${words(impact.severity)}`)
              .join(", ") || words(issue.severity ?? "issue")
          }`,
          issue.ruleName,
          issue.message,
          ...issue.locations.map(
            (location, index) =>
              `${index + 1}. ${location.path ?? "unknown file"}${location.line === null ? "" : `:${location.line}`} ${location.message}`,
          ),
        ].join("\n"),
        commentRangeLabel: issue.line === null ? "file" : String(issue.line),
      }));
  };
  return { ...data, rows: data.rows.flatMap((row) => [row, ...under(row)]) };
}

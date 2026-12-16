/** The repository a finding names, and its file and line, as the turns that list it say it. */
export const findingLocation = (finding: {
  readonly repository?: string | undefined;
  readonly file: string;
  readonly line: number | null;
}): string => {
  const at = finding.line === null ? finding.file : `${finding.file}:${finding.line}`;
  if (finding.repository === undefined) return at;
  return finding.repository === ""
    ? `${at} in the project folder`
    : `${at} in repository ${finding.repository}`;
};

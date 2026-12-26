/** `file:line`, or the file alone when the finding concerns the whole file. */
export function factoryFindingLocation(file: string, line: number | null): string {
  return line === null ? file : `${file}:${line}`;
}

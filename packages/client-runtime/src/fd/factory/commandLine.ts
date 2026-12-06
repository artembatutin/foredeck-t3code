import type { FactoryCommandDraft } from "./settingsDraft.ts";

const isBlank = (char: string) => char === " " || char === "\t";

/**
 * Splits a typed line into an executable and its arguments, as the one command field reads it.
 * Words break on spaces and tabs; quotes keep their text literally and have no escapes, so a
 * Windows path stays as typed. An unclosed quote runs to the end of the line.
 */
export function factoryCommandFromLine(line: string): FactoryCommandDraft {
  const words: Array<string> = [];
  let word: string | null = null;
  let at = 0;
  while (at < line.length) {
    const char = line[at]!;
    if (isBlank(char)) {
      if (word !== null) words.push(word);
      word = null;
      at += 1;
    } else if (char === '"' || char === "'") {
      const close = line.indexOf(char, at + 1);
      const end = close === -1 ? line.length : close;
      word = (word ?? "") + line.slice(at + 1, end);
      at = end + 1;
    } else {
      word = (word ?? "") + char;
      at += 1;
    }
  }
  if (word !== null) words.push(word);
  const [executable = "", ...args] = words;
  return { executable, args };
}

const quoteWord = (word: string): string => {
  if (word.length > 0 && !/[ \t'"]/.test(word)) return word;
  if (!word.includes('"')) return `"${word}"`;
  if (!word.includes("'")) return `'${word}'`;
  return word
    .split(/("+)/)
    .filter((piece) => piece.length > 0)
    .map((piece) => (piece.startsWith('"') ? `'${piece}'` : `"${piece}"`))
    .join("");
};

/** Writes a command as it would be typed, quoting only the words that need it to split back. */
export function factoryCommandLine(command: FactoryCommandDraft): string {
  if (command.executable.length === 0 && command.args.length === 0) return "";
  return [command.executable, ...command.args].map(quoteWord).join(" ");
}

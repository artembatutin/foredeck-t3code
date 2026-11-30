import { boundedSonarMessage } from "./errors.ts";

/** How much of one rule's guidance an agent is handed. */
const GUIDANCE_MAX = 1500;

const ENTITIES: Readonly<Record<string, string>> = {
  "&lt;": "<",
  "&gt;": ">",
  "&amp;": "&",
  "&quot;": '"',
  "&#39;": "'",
  "&nbsp;": " ",
};

/** SonarQube's rule HTML as plain text: tags gone, blocks on their own lines. */
const htmlToText = (html: string): string =>
  html
    .replaceAll(/<\s*(script|style)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/giu, "")
    .replaceAll(/<\s*li[^>]*>/giu, "\n- ")
    .replaceAll(/<\s*\/?\s*(p|div|h[1-6]|pre|ul|ol|br|tr|table)[^>]*>/giu, "\n")
    .replaceAll(/<[^>]+>/gu, "")
    .replaceAll(/&(lt|gt|amp|quot|#39|nbsp);/gu, (entity) => ENTITIES[entity] ?? entity)
    .replaceAll(/[ \t]+/gu, " ")
    .replaceAll(/\n\s*\n+/gu, "\n")
    .trim();

const SECTION_TITLES: Readonly<Record<string, string>> = {
  introduction: "About",
  root_cause: "Why this is an issue",
  how_to_fix: "How to fix it",
  assess_the_problem: "Assess the risk",
  resources: "",
  default: "",
};

/** A rule's description and fix guidance as bounded text, from whichever form the server sent. */
export const ruleGuidance = (rule: {
  readonly descriptionSections?:
    | ReadonlyArray<{ readonly key: string; readonly content?: string | undefined }>
    | undefined;
  readonly htmlDesc?: string | undefined;
  readonly mdDesc?: string | undefined;
}): string => {
  const sections = (rule.descriptionSections ?? [])
    // Links to further reading are no help in fixing the line in front of the reader.
    .filter((section) => section.key !== "resources" && (section.content ?? "").trim() !== "")
    .map((section) => {
      const title = SECTION_TITLES[section.key] ?? "";
      const text = htmlToText(section.content ?? "");
      return title === "" ? text : `${title}:\n${text}`;
    });
  const text =
    sections.length > 0 ? sections.join("\n") : htmlToText(rule.htmlDesc ?? rule.mdDesc ?? "");
  return text.length <= GUIDANCE_MAX ? text : `${text.slice(0, GUIDANCE_MAX - 1)}…`;
};

/** The connection a checkout's `sonar-project.properties` names, where it names one. */
export const parseSonarProperties = (
  text: string,
): {
  readonly projectKey: string | null;
  readonly organization: string | null;
  readonly serverUrl: string | null;
} => {
  const values = new Map<string, string>();
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#") || line.startsWith("!")) continue;
    const match = /^([^=:\s]+)\s*[=:]\s*(.*)$/u.exec(line);
    if (match?.[1] !== undefined && match[2] !== undefined) {
      values.set(match[1], boundedSonarMessage(match[2]));
    }
  }
  const value = (name: string) => {
    const found = values.get(name) ?? "";
    return found === "" ? null : found;
  };
  return {
    projectKey: value("sonar.projectKey"),
    organization: value("sonar.organization"),
    serverUrl: value("sonar.host.url"),
  };
};

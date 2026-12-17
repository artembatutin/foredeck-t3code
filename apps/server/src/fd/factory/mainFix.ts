import { FACTORY_AUTOPILOT_LABEL, type FactoryCommand } from "@t3tools/contracts/fd/factory";
import type { WorkItemCreateInput, WorkSourceId } from "@t3tools/contracts/fd/work-management";

import { shownText, withoutSecrets } from "./git/shownText.ts";
import { firstPublishable } from "./pipeline/comments.ts";

/**
 * The Work item a failed main check writes so an unattended project fixes its own base branch: the
 * one item that may start while that failure holds the queue (see `FactoryService.startNext`).
 */

/** The commit as a title names it. */
const shortCommit = (commit: string) => commit.slice(0, 12);

/** The command as one line: each argument with a space or a quote is quoted. */
const commandLine = ({ executable, args }: FactoryCommand) =>
  [executable, ...args]
    .map((part) => (/[\s"'`]/.test(part) ? JSON.stringify(part) : part))
    .join(" ");

/** A fence longer than any backtick run in `text`, so the log cannot close it. */
const fenceFor = (text: string) =>
  "`".repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map(([run]) => run.length + 1)));

/** A repository of a workspace's main check, named from the project folder (empty for its own). */
export interface MainCheckRepository {
  readonly name: string;
  readonly commit: string;
}

const repositoryLines = (repositories: ReadonlyArray<MainCheckRepository>) =>
  repositories.map(
    ({ name, commit }) => `- ${name === "" ? "the project folder" : `\`${name}\``}: ${commit}`,
  );

/**
 * The fix item's input: titled with the command and commit (or the repositories, each listed with
 * its commit), priority high, the queue label when the project starts items by itself, and the
 * command and the end of its log, credentials removed. Title and description fall back to text
 * without the quoted command or log when those fail the publish check Factory's comments pass.
 */
export const mainFixInput = (input: {
  readonly sourceId: WorkSourceId;
  readonly command: FactoryCommand;
  readonly commit: string;
  readonly code: number | null;
  readonly timedOut: boolean;
  readonly tail: { readonly text: string; readonly cut: boolean } | undefined;
  readonly automatic: boolean;
  readonly clientRequestId: string;
  /** Each repository of a project of several, with the commit the check ran on. */
  readonly repositories?: ReadonlyArray<MainCheckRepository> | undefined;
}): WorkItemCreateInput => {
  const { commit, timedOut, code, tail, repositories } = input;
  const command = shownText(commandLine(input.command));
  const where =
    repositories === undefined ? `on ${shortCommit(commit)}` : "across the project's repositories";
  const fixedTitle = `Fix main: the main check fails ${where}`;
  const title = firstPublishable([`Fix main: ${command} fails ${where}`], fixedTitle);
  const ended = timedOut
    ? "It timed out."
    : code === null
      ? "It ended without an exit code."
      : `It exited with code ${code}.`;
  const opening =
    repositories === undefined
      ? [
          `Factory's main check failed on commit ${commit}, after running once more. While it fails, Factory starts no other item by itself; this one may start.`,
          "",
          "Make the main check pass on the base branch. Fix the cause, not the check.",
        ]
      : [
          "Factory's main check failed on the project's repositories together, each at the commit below, after running once more. While it fails, Factory starts no other item by itself; this one may start.",
          "",
          ...repositoryLines(repositories),
          "",
          "Make the main check pass on the repositories' default branches. Fix the cause, not the check.",
        ];
  const withCommand = [...opening, "", `Command: \`${command}\``, ended];
  const log =
    tail === undefined
      ? undefined
      : (() => {
          const text = withoutSecrets(tail.text);
          const fence = fenceFor(text);
          return [
            "",
            tail.cut ? "The end of its log:" : "Its log:",
            "",
            `${fence}text`,
            text,
            fence,
          ];
        })();
  const body = firstPublishable(
    [...(log === undefined ? [] : [[...withCommand, ...log].join("\n")]), withCommand.join("\n")],
    [...opening, "", ended].join("\n"),
  );
  return {
    sourceId: input.sourceId,
    title,
    body,
    priority: "high",
    ...(input.automatic ? { labels: [FACTORY_AUTOPILOT_LABEL] } : {}),
    clientRequestId: input.clientRequestId,
  };
};

/** The note an unstarted fix item is closed with once a main check passes. */
export const mainFixClosedNote = (
  commit: string,
  repositories?: ReadonlyArray<MainCheckRepository> | undefined,
) =>
  repositories === undefined
    ? `Factory closed this item: the main check passed on commit ${commit}, so there is nothing left to fix.`
    : [
        "Factory closed this item: the main check passed on the project's repositories, so there is nothing left to fix. It checked:",
        "",
        ...repositoryLines(repositories),
      ].join("\n");

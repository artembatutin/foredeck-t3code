import { GitCommandError } from "@t3tools/contracts/git";
import * as Schema from "effect/Schema";

import { gitFailureDiagnosticsOf } from "../../vcs/GitVcsDriverCore.ts";
import { WorkDomainError } from "../work-management/index.ts";
import { hostFailureSentence, isHostFailure } from "./git/hostFailure.ts";
import { shownText } from "./git/shownText.ts";

const isGitCommandError = Schema.is(GitCommandError);
const isWorkDomainError = Schema.is(WorkDomainError);

/** Factory's errors build their messages from their own fields, never from a cause's text. */
const FACTORY_TAG = /^Factory[A-Za-z0-9]*$/;

/** The error's class name, for the log only: a block's detail never ends in one. */
export const errorTagOf = (error: unknown) =>
  typeof error === "object" && error !== null && "_tag" in error && typeof error._tag === "string"
    ? error._tag
    : null;

const messageOf = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  "message" in error &&
  typeof error.message === "string" &&
  error.message.trim().length > 0
    ? error.message
    : null;

const ended = (text: string) => (/[.!?…]$/.test(text) ? text : `${text}.`);

/**
 * Why Factory could not `what` (such as "open the pull request"), as a sentence naming the cause:
 * a Factory error's fixed message, what Work said, Git's first diagnostic line, which of four ways
 * the host failed, or, for an error nobody mapped, that it was unexpected and its message. Text
 * from outside Factory is cut to a line with credentials removed.
 */
export const failureSentence = (what: string, error: unknown): string => {
  const message = messageOf(error);
  const tag = errorTagOf(error);
  if (tag !== null && FACTORY_TAG.test(tag) && message !== null) {
    return `Factory could not ${what}. ${ended(message)}`;
  }
  if (isWorkDomainError(error) && message !== null) {
    return `Factory could not ${what}: ${ended(shownText(message))}`;
  }
  if (isGitCommandError(error)) {
    const { subcommand, diagnostic } = gitFailureDiagnosticsOf(error) ?? {};
    const attempted = subcommand === undefined ? "Git" : `git ${subcommand}`;
    return `Factory could not ${what}: ${attempted} failed: ${ended(shownText(diagnostic ?? error.detail))}`;
  }
  if (isHostFailure(error)) {
    return `Factory could not ${what}: ${hostFailureSentence(error)}`;
  }
  return message === null
    ? `Factory hit an unexpected error while trying to ${what}.`
    : `Factory hit an unexpected error while trying to ${what}: ${ended(shownText(message))}`;
};

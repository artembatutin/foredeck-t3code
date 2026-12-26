import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

import { FOREDECK_PRODUCT_NAME } from "./fd/branding/index.ts";

import {
  type LinkedPrompt,
  type NewThreadLink,
  parseNewThreadLink as parseNewThreadLinkWith,
  parseThreadLinkPrompt as parseThreadLinkPromptWith,
  PROMPT_LINK_MAX_PROMPT_LENGTH,
  type PromptLinkError,
  type PromptLinkResult,
  type PromptLinkSourceControl,
} from "./promptLinks.ts";

export interface PromptLinkFormatOptions {
  readonly locale?: string | undefined;
}

export function promptLinkErrorMessage(
  error: PromptLinkError,
  resolve: M,
  options?: PromptLinkFormatOptions,
): string {
  switch (error) {
    case "prompt-too-long": {
      const maxLength = options
        ? PROMPT_LINK_MAX_PROMPT_LENGTH.toLocaleString(options.locale)
        : PROMPT_LINK_MAX_PROMPT_LENGTH.toLocaleString("en-US");
      return resolve(
        msg`This prompt is longer than ${{ maxLength }} characters, so ${{ product: FOREDECK_PRODUCT_NAME }} did not open it.`,
      );
    }
    case "prompt-only-hidden":
      return resolve(
        msg`This prompt had only hidden characters, so it may be malicious. ${{ product: FOREDECK_PRODUCT_NAME }} did not open it.`,
      );
    case "unreadable-pull-request":
      return resolve(
        msg`This link names a pull request ${{ product: FOREDECK_PRODUCT_NAME }} cannot read.`,
      );
    case "missing-prompt":
      return resolve(msg("This link has no prompt."));
    case "unreadable-repository":
      return resolve(
        msg`This link names a repository ${{ product: FOREDECK_PRODUCT_NAME }} cannot read.`,
      );
  }
}

/** @public */
export function parseNewThreadLink(
  search: string,
  sourceControl: PromptLinkSourceControl,
  resolve: M = mSource,
  options?: PromptLinkFormatOptions,
): PromptLinkResult<NewThreadLink> {
  return parseNewThreadLinkWith(search, sourceControl, (error) =>
    promptLinkErrorMessage(error, resolve, options),
  );
}

/** @public */
export function parseThreadLinkPrompt(
  search: string,
  resolve: M = mSource,
  options?: PromptLinkFormatOptions,
): PromptLinkResult<LinkedPrompt | null> {
  return parseThreadLinkPromptWith(search, (error) =>
    promptLinkErrorMessage(error, resolve, options),
  );
}

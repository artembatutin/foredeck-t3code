import { workMentionMarkdown } from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ComposerContextId } from "@t3tools/contracts/composerContext";
import type { WorkPerson } from "@t3tools/contracts/fd/work-management";
import { formatComposerContextHref } from "@t3tools/shared/composerContextReferences";
import { useGT } from "gt-react";
import { useState } from "react";

import ChatMarkdown, { type ChatMarkdownContextReference } from "../../components/ChatMarkdown";
import { useTallEnoughToFold } from "../../components/chat/useTallEnoughToFold";
import { Button } from "../../components/ui/button";

const MENTION_KIND = "work-mention";
const NO_MENTIONS: ReadonlyArray<WorkPerson> = [];

const mentionHref = (index: number) =>
  formatComposerContextHref(MENTION_KIND, `m${index}` as ComposerContextId);

const renderMention = (reference: ChatMarkdownContextReference) =>
  reference.kind === MENTION_KIND ? (
    <span data-work-mention className="rounded-sm bg-primary/10 px-0.5 font-medium text-primary">
      {reference.label}
    </span>
  ) : (
    <span>{reference.label}</span>
  );

/**
 * Headings one step below a panel section's own title, so a description never outranks the panel.
 * Important because the chat Markdown heading sizes are unlayered and would win over a utility.
 */
export const WORK_MARKDOWN_HEADINGS_CLASS =
  "[&_:is(h1,h2,h3,h4,h5,h6)]:text-xs! [&_:is(h1,h2,h3,h4,h5,h6)]:mt-3! [&_:is(h1,h2,h3,h4,h5,h6)]:mb-1!";

/** Markdown text, with each `@label` of `mentions` shown as a mention rather than typed text. */
export function WorkMarkdown({
  text,
  environmentId,
  fold = false,
  mentions = NO_MENTIONS,
}: {
  text: string;
  environmentId: EnvironmentId;
  fold?: boolean;
  mentions?: ReadonlyArray<WorkPerson> | undefined;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const { ref, tallEnough } = useTallEnoughToFold(fold);
  const folded = tallEnough && !expanded;
  return (
    <div className="flex flex-col items-start">
      <div className={folded ? "max-h-44 w-full overflow-hidden" : "w-full"}>
        <div ref={ref} className={WORK_MARKDOWN_HEADINGS_CLASS}>
          <ChatMarkdown
            text={workMentionMarkdown(text, mentions, mentionHref)}
            renderContextReference={renderMention}
            cwd={undefined}
            environmentId={environmentId}
            isStreaming={false}
            lineBreaks
            headingLevelOffset={3}
          />
        </div>
      </div>
      {tallEnough ? (
        <Button
          size="xs"
          variant="ghost-muted"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? gt`Show less` : gt`Show more`}
        </Button>
      ) : null}
    </div>
  );
}

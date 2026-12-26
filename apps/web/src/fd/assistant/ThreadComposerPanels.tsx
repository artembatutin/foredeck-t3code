import { Fragment } from "react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { isAssistantThread } from "@t3tools/shared/fd/assistant";

import { ThreadReviewCard } from "../pull-request-review";
import { ThreadProposalCard } from "../work-management";
import { AssignmentsPanel } from "./AssignmentsPanel";

/**
 * The fd panels above a server thread's composer: the assistant's Ideas and Assignments on an
 * assistant thread, and the proposed-items and review cards on every thread. One key covers both, so they
 * start fresh when the thread changes and never share a key as siblings, which leaked a copy of
 * one of them on each re-render of the chat view.
 */
export function ThreadComposerPanels({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  return (
    <Fragment key={scopedThreadKey(threadRef)}>
      {isAssistantThread(threadRef.threadId) ? <AssignmentsPanel threadRef={threadRef} /> : null}
      <ThreadProposalCard threadRef={threadRef} />
      <ThreadReviewCard threadRef={threadRef} />
    </Fragment>
  );
}

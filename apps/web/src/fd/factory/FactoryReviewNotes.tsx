import { factoryNoteFolds, type FactoryReviewNote } from "@t3tools/client-runtime/fd/factory";
import { T, useGT, Var } from "gt-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import type { FactoryReviewLine } from "./itemSection";

/**
 * A review's line and what it raised. Reviewer text is rendered as text, never as HTML or
 * Markdown, so nothing in it can run or link anywhere.
 */
export function ReviewEvidence({ review }: { readonly review: FactoryReviewLine }) {
  return (
    <>
      <p>
        <T>
          Review: <Var>{review.text}</Var>
        </T>
      </p>
      <ReviewNotesList notes={review.notes} />
      {review.omitted !== undefined ? (
        <p className="ps-3 text-muted-foreground">{review.omitted}</p>
      ) : null}
    </>
  );
}

/**
 * What a review raised, as plain text: severity, location and the reviewer's words. Never
 * rendered as HTML or Markdown.
 */
export function ReviewNotesList({ notes }: { readonly notes: ReadonlyArray<FactoryReviewNote> }) {
  const gt = useGT();
  if (notes.length === 0) return null;
  return (
    <ul className="space-y-1 ps-3" aria-label={gt`Review findings`}>
      {notes.map((note) => (
        <li key={note.key}>
          <p>
            <span className="font-medium">{note.label}</span>
            {note.required ? ` · ${gt({ context: "review finding" })`Required`}` : null}
            {note.blocking ? ` · ${gt({ context: "review finding" })`Blocking`}` : null}
            {note.location !== undefined ? (
              <span className="font-mono text-muted-foreground"> {note.location}</span>
            ) : null}
          </p>
          <ReviewNoteDetail detail={note.detail} />
        </li>
      ))}
    </ul>
  );
}

/** A note's words, cut to three lines with "more" when long; "more" opens it in place. */
function ReviewNoteDetail({ detail }: { readonly detail: string }) {
  const [shown, setShown] = useState(false);
  const folded = !shown && factoryNoteFolds(detail);
  return (
    <>
      <p className={cn("whitespace-pre-wrap break-words", folded && "line-clamp-3")}>{detail}</p>
      {folded ? (
        <button
          type="button"
          className="rounded-sm text-muted-foreground underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          onClick={() => setShown(true)}
        >
          <T context="opens the rest of a cut review note">more</T>
        </button>
      ) : null}
    </>
  );
}

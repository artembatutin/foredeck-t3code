import type { FactoryReviewNote } from "@t3tools/client-runtime/fd/factory";
import { T, useGT, Var } from "gt-react";
import { useState } from "react";

import { ReviewRow, SeverityBadge } from "../review-findings";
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
 * What a review raised, one row each: a finding by its shown severity and location, any other
 * note by its label, Blocking when it blocks. Choosing a row opens its words in place.
 */
export function ReviewNotesList({ notes }: { readonly notes: ReadonlyArray<FactoryReviewNote> }) {
  const gt = useGT();
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  if (notes.length === 0) return null;
  const toggle = (key: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  return (
    <ul className="ps-3" aria-label={gt`Review findings`}>
      {notes.map((note) => (
        <ReviewRow
          key={note.key}
          badge={
            note.severity !== undefined ? (
              <SeverityBadge severity={note.severity} />
            ) : note.blocking ? (
              <SeverityBadge severity="blocking" />
            ) : null
          }
          {...(note.severity === undefined ? { label: note.label } : {})}
          {...(note.location === undefined ? {} : { location: note.location })}
          text={note.detail}
          expanded={open.has(note.key)}
          onPress={() => toggle(note.key)}
        />
      ))}
    </ul>
  );
}

import {
  factoryBlockedByReview,
  type FactoryReviewNote,
  factoryReviewNotes,
} from "@t3tools/client-runtime/fd/factory";
import type { FactoryDelivery } from "@t3tools/contracts/fd/factory";
import { part, plural, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { ReviewRow, SeverityBadge } from "../review-findings";

const CARD_REVIEW_NOTES = 3;

/** The last review's notes on the card of a delivery its review blocked, so what to fix reads there. */
export function FactoryReviewBlockNotes({
  delivery,
}: {
  readonly delivery: FactoryDelivery | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const review =
    delivery !== undefined && factoryBlockedByReview(delivery)
      ? delivery.reviews.at(-1)
      : undefined;
  const notes = review === undefined ? [] : factoryReviewNotes(review, messages).notes;
  if (notes.length === 0) return null;
  const count = notes.length;
  const more = count - CARD_REVIEW_NOTES;
  return (
    <View accessibilityLabel={gt`Reviewer notes`} className="gap-1 pt-1">
      <Text className="text-xs font-t3-medium text-foreground">
        {gt`${plural({ count }, { one: part`The reviewer left ${{ count }} note for you.`, other: part`The reviewer left ${{ count }} notes for you.` })}`}
      </Text>
      <FactoryReviewNotesList notes={notes.slice(0, CARD_REVIEW_NOTES)} />
      {more > 0 ? (
        <Text className="ps-3 text-xs text-foreground-muted">{gt`${{ more }} more under Details`}</Text>
      ) : null}
    </View>
  );
}

/**
 * A review's notes, one row each: a finding by its shown severity and location, any other note by
 * its label, Blocking when it blocks. Choosing a row opens its words in place.
 */
export function FactoryReviewNotesList({
  notes,
}: {
  readonly notes: ReadonlyArray<FactoryReviewNote>;
}) {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = (key: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  return notes.map((note) => (
    <View key={note.key} className="ps-3">
      <ReviewRow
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
    </View>
  ));
}

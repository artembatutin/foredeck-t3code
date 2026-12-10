import {
  factoryBlockedByReview,
  factoryNoteFolds,
  type FactoryReviewNote,
  factoryReviewNotes,
} from "@t3tools/client-runtime/fd/factory";
import type { FactoryDelivery } from "@t3tools/contracts/fd/factory";
import { part, plural, T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";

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

/** A review's notes, each with its label and words. Reviewer text is plain text, never markup. */
export function FactoryReviewNotesList({
  notes,
}: {
  readonly notes: ReadonlyArray<FactoryReviewNote>;
}) {
  const gt = useGT();
  return notes.map((note) => (
    <View key={note.key} className="ps-3">
      <Text className="text-xs font-t3-medium text-foreground">
        {note.label}
        {note.required ? ` · ${gt({ context: "review note severity" })`Required`}` : ""}
        {note.blocking ? ` · ${gt({ context: "review note severity" })`Blocking`}` : ""}
        {note.location !== undefined ? ` ${note.location}` : ""}
      </Text>
      <ReviewNoteDetail detail={note.detail} />
    </View>
  ));
}

/** A note's words, cut to three lines with "more" when long; "more" opens it in place. */
function ReviewNoteDetail({ detail }: { readonly detail: string }) {
  const [shown, setShown] = useState(false);
  const folded = !shown && factoryNoteFolds(detail);
  return (
    <>
      <Text selectable className="text-xs text-foreground" numberOfLines={folded ? 3 : undefined}>
        {detail}
      </Text>
      {folded ? (
        <Pressable
          accessibilityRole="button"
          hitSlop={8}
          className="self-start active:opacity-70"
          onPress={() => setShown(true)}
        >
          <Text className="text-xs font-t3-medium text-primary-text">
            <T context="opens the rest of a cut review note">more</T>
          </Text>
        </Pressable>
      ) : null}
    </>
  );
}

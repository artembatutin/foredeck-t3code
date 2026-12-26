import { msg, mSource as m } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";

export const UNSEEN_FINISH_LABEL = msg({
  context: "thread status: finished, not opened since",
})`Finished, not seen yet`;

/** A card's time as a screen reader hears it: the age, then the unread dot beside it. */
export function unseenFinishTimeSpeech(
  timeLabel: string,
  unseenFinish: boolean,
  resolve: MessageResolver = m,
): string {
  return unseenFinish ? `${timeLabel}, ${resolve(UNSEEN_FINISH_LABEL)}` : timeLabel;
}

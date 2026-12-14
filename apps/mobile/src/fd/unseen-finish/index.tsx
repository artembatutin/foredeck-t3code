import { useMessages } from "gt-react-native";
import { View } from "react-native";

import { UNSEEN_FINISH_LABEL } from "./speech";

export { unseenFinishTimeSpeech } from "./speech";

/** The unread dot beside a thread card's time: a finish the owner has not opened since. */
export function UnseenFinishDot() {
  const messages = useMessages();
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={messages(UNSEEN_FINISH_LABEL)}
      className="size-2 rounded-full bg-adaptive-sky-600-400"
    />
  );
}

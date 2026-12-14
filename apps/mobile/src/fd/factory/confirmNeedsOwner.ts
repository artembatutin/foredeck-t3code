import { factoryNeedsOwner } from "@t3tools/client-runtime/fd/factory";
import { Alert } from "react-native";

/**
 * Asks before a manual Deliver of an item waiting on its owner, as Factory never starts one by
 * itself; resolves true when the delivery may go ahead.
 */
export const confirmFactoryDeliver = (
  item: { readonly labels?: ReadonlyArray<string> | undefined },
  text: { readonly question: string; readonly cancel: string; readonly deliver: string },
): Promise<boolean> =>
  factoryNeedsOwner(item)
    ? new Promise((resolve) =>
        Alert.alert(
          text.question,
          undefined,
          [
            { text: text.cancel, style: "cancel", onPress: () => resolve(false) },
            { text: text.deliver, onPress: () => resolve(true) },
          ],
          { cancelable: true, onDismiss: () => resolve(false) },
        ),
      )
    : Promise.resolve(true);

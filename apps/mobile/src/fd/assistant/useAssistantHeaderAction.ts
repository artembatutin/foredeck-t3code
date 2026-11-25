import { useNavigation } from "@react-navigation/native";
import { useCallback } from "react";

import { useAssistantEnvironments } from "./state";

/**
 * The header's Assistant entry: null until this device may run agents on an environment whose
 * server offers Factory, so each platform's header can add it without knowing the assistant.
 */
export function useAssistantHeaderAction(): { readonly onPress: () => void } | null {
  const available = useAssistantEnvironments().length > 0;
  const navigation = useNavigation();
  const onPress = useCallback(() => navigation.navigate("Assistant"), [navigation]);
  return available ? { onPress } : null;
}

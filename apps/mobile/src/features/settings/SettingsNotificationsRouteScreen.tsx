import { useGT } from "gt-react-native";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { SettingsScreen } from "./components/SettingsScreen";

// Foredeck registers no push token with a relay, so nothing can reach a closed app.
export function SettingsNotificationsRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  return (
    <SettingsScreen title={gt`Notifications`}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-3 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <Text className="text-base text-foreground">
          {gt`While the app is open and connected, threads waiting for your approval or input show in the thread list.`}
        </Text>
        <Text className="text-base text-foreground-muted">
          {gt`The app sends no alerts while it is closed: this device registers with no push service.`}
        </Text>
      </ScrollView>
    </SettingsScreen>
  );
}

import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useGT } from "gt-react-native";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import {
  ConnectionTracesSwitch,
  connectionTracesAvailable,
} from "../observability/ConnectionTracesSwitch";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { SettingsSection } from "../settings/components/SettingsSection";

export function SettingsDiagnosticsRouteScreen() {
  const insets = useSafeAreaInsets();
  const gt = useGT();

  return (
    <SettingsScreen title={gt`Diagnostics`}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {connectionTracesAvailable ? <ConnectionTracesSetting /> : null}
      </ScrollView>
    </SettingsScreen>
  );
}

function ConnectionTracesSetting() {
  const gt = useGT();
  return (
    <View className="gap-3">
      <SettingsSection title={gt`Connection diagnostics`}>
        <ConnectionTracesSwitch />
      </SettingsSection>
      <Text className="px-2 text-sm leading-normal text-foreground-muted">
        {gt`When the app connects to a computer through ${{ product: "T3 Connect" }}, it sends the T3 Code team how long each step took, any error type, an ID for this app session, and the app version. Traces never include your threads, prompts, or code.`}
      </Text>
    </View>
  );
}

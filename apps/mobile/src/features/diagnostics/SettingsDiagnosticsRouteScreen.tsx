import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useGT } from "gt-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SettingsScreen } from "../settings/components/SettingsScreen";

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
      />
    </SettingsScreen>
  );
}

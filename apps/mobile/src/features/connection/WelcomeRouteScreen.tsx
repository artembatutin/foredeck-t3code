import { useAtomValue } from "@effect/atom-react";
import { useIsFocused, useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { FOREDECK_PRODUCT_NAME } from "@t3tools/shared/fd/branding";
import { useGT } from "gt-react-native";
import { useEffect } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { environmentCatalog } from "../../connection/catalog";
import { ForedeckAnchor } from "../../fd/branding";
import { releaseLaunchSplashForWelcome } from "../../lib/launch-splash";

/** The first screen of an app with no paired machine. */
export function WelcomeRouteScreen() {
  const gt = useGT();
  const navigation = useNavigation<NativeStackNavigationProp<ReactNavigation.RootParamList>>();
  const insets = useSafeAreaInsets();
  const focused = useIsFocused();
  const paired = useAtomValue(
    environmentCatalog.catalogValueAtom,
    (catalog) => catalog.entries.size > 0,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- React mounts Welcome before iOS presents it; hiding the launch splash before then shows what is under it.
  useEffect(
    () =>
      navigation.addListener("transitionEnd", (event) => {
        if (!event.data.closing) releaseLaunchSplashForWelcome();
      }),
    [navigation],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Pairing finishes in a sheet above this screen; close once that sheet is gone.
  useEffect(() => {
    if (focused && paired) navigation.goBack();
  }, [focused, navigation, paired]);

  return (
    <View className="flex-1 bg-screen">
      <ScreenScrollView
        contentInsetAdjustmentBehavior="never"
        showsVerticalScrollIndicator={false}
        alwaysBounceVertical={false}
        contentContainerStyle={{
          flexGrow: 1,
          justifyContent: "center",
          alignItems: "center",
          paddingTop: insets.top + 24,
          paddingBottom: Math.max(insets.bottom, 20) + 24,
        }}
      >
        <View className="w-full max-w-[432px] items-center px-6">
          <ForedeckAnchor height={88} colorClassName="text-foreground" />
          <Text
            accessibilityRole="header"
            className="mt-8 text-center text-3xl font-t3-bold text-foreground"
          >
            {gt`Welcome to ${{ product: FOREDECK_PRODUCT_NAME }}`}
          </Text>
          <Text className="mt-3 text-center text-base text-foreground-muted">
            {gt`Pair this device with a computer that runs ${{ product: FOREDECK_PRODUCT_NAME }}.`}
          </Text>
          <View className="mt-9 w-full gap-2">
            <Button
              fullWidth
              tone="primary"
              label={gt`Connect a computer`}
              onPress={() => navigation.navigate("ConnectionsNew", { mode: "direct" })}
            />
            <Button fullWidth label={gt`Not now`} onPress={() => navigation.goBack()} />
          </View>
        </View>
      </ScreenScrollView>
    </View>
  );
}

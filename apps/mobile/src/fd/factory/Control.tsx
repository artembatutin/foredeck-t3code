import type { ReactNode } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";

/** A heading for one part of the Factory section, with optional detail beside it. */
export function SectionTitle({
  children,
  trailing,
}: {
  readonly children: ReactNode;
  readonly trailing?: ReactNode;
}) {
  return (
    <View className="min-h-8 flex-row flex-wrap items-center gap-2">
      <Text className="text-base font-t3-semibold text-foreground">{children}</Text>
      {trailing}
    </View>
  );
}

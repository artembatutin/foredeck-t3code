import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";

/** A section heading in Arrange threads; only one given a toggle opens and closes, and shows so. */
export function ArrangementSectionHeading(props: {
  readonly label: string;
  readonly disclosure?: { readonly expanded: boolean; readonly onToggle: () => void };
}) {
  const label = (
    <Text className="text-sm font-t3-semibold text-foreground-muted">{props.label}</Text>
  );
  if (!props.disclosure) {
    return <View className="flex-1 justify-center self-stretch">{label}</View>;
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: props.disclosure.expanded }}
      className="flex-1 flex-row items-center justify-between gap-2 self-stretch"
      onPress={props.disclosure.onToggle}
    >
      {label}
      <SymbolView
        name="chevron.down"
        size={10}
        tintColorClassName="accent-foreground-muted"
        type="monochrome"
        style={{ transform: [{ rotate: props.disclosure.expanded ? "180deg" : "0deg" }] }}
      />
    </Pressable>
  );
}

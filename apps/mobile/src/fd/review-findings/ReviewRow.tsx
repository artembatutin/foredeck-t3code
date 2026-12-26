import { useGT } from "gt-react-native";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { ListSection } from "../../components/ui/ListSection";
import { cn } from "../../lib/cn";

const firstLine = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0) ?? "";

/**
 * One thing a review raised, as one compact line: its badge, where it points and the first line
 * of the reviewer's words. Choosing it opens the whole text, and `children`, in place. Reviewer
 * words are plain text, never Markdown or HTML.
 */
export function ReviewRow({
  badge,
  label,
  location,
  text,
  leading,
  trailing,
  dimmed = false,
  struck = false,
  expanded,
  onPress,
  children,
}: {
  readonly badge?: ReactNode;
  readonly label?: string;
  readonly location?: string;
  readonly text: string;
  readonly leading?: ReactNode;
  readonly trailing?: ReactNode;
  readonly dimmed?: boolean;
  readonly struck?: boolean;
  readonly expanded: boolean;
  readonly onPress: () => void;
  readonly children?: ReactNode;
}) {
  return (
    <View className={cn("gap-1.5", dimmed && "opacity-50")}>
      <View className="min-w-0 flex-row items-center gap-3">
        {leading}
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          className={cn(
            "min-w-0 flex-1 flex-row gap-2 active:opacity-70",
            expanded ? "items-start" : "items-center",
          )}
          onPress={onPress}
        >
          {badge}
          {label !== undefined ? (
            <Text className="text-xs font-t3-medium text-foreground">{label}</Text>
          ) : null}
          {location !== undefined ? (
            <Text
              selectable={expanded}
              numberOfLines={expanded ? undefined : 1}
              className="max-w-[45%] shrink font-mono text-xs text-foreground-muted"
            >
              {location}
            </Text>
          ) : null}
          <Text
            selectable={expanded}
            numberOfLines={expanded ? undefined : 1}
            className={cn("min-w-0 flex-1 text-sm text-foreground", struck && "line-through")}
          >
            {expanded ? text : firstLine(text)}
          </Text>
        </Pressable>
        {trailing}
      </View>
      {expanded && children !== undefined ? <View className="gap-1">{children}</View> : null}
    </View>
  );
}

/** What the reviewer could not check, titled and drawn the same in every review card. */
export function NotVerifiedSection({ items }: { readonly items: ReadonlyArray<string> }) {
  const gt = useGT();
  if (items.length === 0) return null;
  return (
    <ListSection title={gt`Not verified`}>
      {items.map((text, index) => (
        <View key={text} className={index === 0 ? undefined : "border-t border-border-subtle"}>
          <Text selectable className="px-4 py-3 text-sm text-foreground">
            {text}
          </Text>
        </View>
      ))}
    </ListSection>
  );
}

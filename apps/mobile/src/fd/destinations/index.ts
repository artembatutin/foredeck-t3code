import { useGT } from "gt-react-native";
import { Platform } from "react-native";

import type { AppBarMenu, AppBarMenuItem } from "../../components/ui/AppBar.types";
import { useAssistantHeaderAction } from "../assistant";
import { useFactoryHeaderAction } from "../factory";
import { useWorkHeaderAction } from "../work-management";

// Android menus resolve images as drawables, which SF Symbol names are not.
const menuIcon = (name: string) => (Platform.OS === "ios" ? { icon: name } : {});

/**
 * The home header's one Foredeck entry: Assistant, Work and Factory in a single menu, so the
 * phone header keeps room for search and compose. Null until any of them is available.
 */
export function useForedeckHeaderMenu(): AppBarMenu | null {
  const assistant = useAssistantHeaderAction();
  const work = useWorkHeaderAction();
  const factory = useFactoryHeaderAction();
  const gt = useGT();
  const items: AppBarMenuItem[] = [];
  if (assistant)
    items.push({
      id: "assistant",
      title: gt("Assistant"),
      ...menuIcon("bubble.left.and.bubble.right"),
      onPress: assistant.onPress,
    });
  if (work)
    items.push({
      id: "work",
      title: gt("Work", { $context: "work items screen title" }),
      ...menuIcon("checklist"),
      onPress: work.onPress,
    });
  if (factory)
    items.push({
      id: "factory",
      // oxlint-disable-next-line t3code/no-untranslated-copy -- Factory is a product name
      title: "Factory",
      ...menuIcon("hammer"),
      onPress: factory.onPress,
    });
  if (items.length === 0) return null;
  // oxlint-disable-next-line t3code/no-untranslated-copy -- Foredeck is a product name
  return { title: "Foredeck", icon: "square.grid.2x2", items };
}

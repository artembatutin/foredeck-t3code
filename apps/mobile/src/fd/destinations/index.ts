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
  const items: AppBarMenuItem[] = [];
  if (assistant)
    items.push({
      id: "assistant",
      title: "Assistant",
      ...menuIcon("bubble.left.and.bubble.right"),
      onPress: assistant.onPress,
    });
  if (work)
    items.push({ id: "work", title: "Work", ...menuIcon("checklist"), onPress: work.onPress });
  if (factory)
    items.push({
      id: "factory",
      title: "Factory",
      ...menuIcon("hammer"),
      onPress: factory.onPress,
    });
  if (items.length === 0) return null;
  return { title: "Foredeck", icon: "square.grid.2x2", items };
}

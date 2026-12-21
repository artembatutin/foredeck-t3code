import type { ThemeAppearance } from "../../themePalette";

export type ImportedThemeToast = ThemeAppearance | "active";

export function selectImportedTheme(
  modes: ReadonlyArray<ThemeAppearance>,
  savers: {
    readonly saveHalf: (appearance: ThemeAppearance) => boolean;
    readonly persistTheme: () => boolean;
  },
): ImportedThemeToast | null {
  const [onlyMode] = modes;
  if (modes.length === 1 && onlyMode !== undefined) {
    return savers.saveHalf(onlyMode) ? onlyMode : null;
  }
  return savers.persistTheme() ? "active" : null;
}

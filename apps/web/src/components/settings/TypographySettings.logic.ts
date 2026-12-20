export type FontFamilyRefusal = "not-found" | "not-monospace";

export function fontFamilyRefusal(input: {
  readonly family: string;
  readonly available: boolean;
  readonly monospace: boolean;
  readonly requireMonospace: boolean;
}): FontFamilyRefusal | null {
  if (input.family.trim().length === 0) return null;
  if (!input.available) return "not-found";
  if (input.requireMonospace && !input.monospace) return "not-monospace";
  return null;
}

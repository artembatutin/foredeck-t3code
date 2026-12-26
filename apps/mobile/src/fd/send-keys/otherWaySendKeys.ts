import type { ComposerEnterBehavior } from "../../lib/composerEnterBehavior";

// Mirrors the native composers: with Return inserting a new line, the modifier plus
// Return sends the chosen way, so Shift is added to send the other way.
export function otherWaySendKeys(platform: string, enterBehavior: ComposerEnterBehavior): string {
  const modifier = platform === "android" ? "Ctrl" : "Command";
  return enterBehavior === "newline" ? `${modifier}-Shift-Return` : `${modifier}-Return`;
}

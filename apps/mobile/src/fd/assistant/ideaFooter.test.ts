import { describe, expect, it } from "vite-plus/test";

import { ideaFooterState } from "./ideaFooter";

describe("ideaFooterState", () => {
  it("opens the conversation, enabled, when none is open and the environment is connected", () => {
    expect(
      ideaFooterState({ conversationOpen: false, connected: true, needsProvider: false }),
    ).toEqual({ action: "openConversation", disabled: false, providerSettings: false });
  });

  it("opens the conversation, disabled, when none is open and the environment is not connected", () => {
    expect(
      ideaFooterState({ conversationOpen: false, connected: false, needsProvider: false }),
    ).toEqual({ action: "openConversation", disabled: true, providerSettings: false });
  });

  it("reviews and starts, enabled, once the conversation is open, connected or not", () => {
    for (const connected of [true, false]) {
      expect(ideaFooterState({ conversationOpen: true, connected, needsProvider: false })).toEqual({
        action: "review",
        disabled: false,
        providerSettings: false,
      });
    }
  });

  it("offers provider settings when no conversation is open and the last open needs a provider", () => {
    expect(
      ideaFooterState({ conversationOpen: false, connected: true, needsProvider: true })
        .providerSettings,
    ).toBe(true);
  });

  it("does not offer provider settings before any refusal or for a refusal that needs no provider", () => {
    for (const connected of [true, false]) {
      expect(
        ideaFooterState({ conversationOpen: false, connected, needsProvider: false })
          .providerSettings,
      ).toBe(false);
    }
  });

  it("does not offer provider settings once the conversation is open, whatever the last refusal was", () => {
    for (const needsProvider of [true, false]) {
      expect(
        ideaFooterState({ conversationOpen: true, connected: true, needsProvider })
          .providerSettings,
      ).toBe(false);
    }
  });
});

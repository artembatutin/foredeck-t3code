import { describe, expect, it } from "vite-plus/test";

import { ideaFooterState } from "./ideaFooter";

describe("ideaFooterState", () => {
  it("opens the conversation, enabled, when none is open and the environment is connected", () => {
    expect(ideaFooterState({ conversationOpen: false, connected: true })).toEqual({
      action: "openConversation",
      disabled: false,
    });
  });

  it("opens the conversation, disabled, when none is open and the environment is not connected", () => {
    expect(ideaFooterState({ conversationOpen: false, connected: false })).toEqual({
      action: "openConversation",
      disabled: true,
    });
  });

  it("reviews and starts, enabled, once the conversation is open, connected or not", () => {
    for (const connected of [true, false]) {
      expect(ideaFooterState({ conversationOpen: true, connected })).toEqual({
        action: "review",
        disabled: false,
      });
    }
  });
});

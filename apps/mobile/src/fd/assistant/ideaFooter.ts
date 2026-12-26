/**
 * What the idea page's footer does. With no open conversation there is nothing to review
 * against, so it opens the conversation, which needs a connection; review and start needs none.
 * A refused open that needs a provider is fixed in provider settings, so the footer offers them.
 */
export function ideaFooterState(input: {
  readonly conversationOpen: boolean;
  readonly connected: boolean;
  readonly needsProvider: boolean;
}): {
  readonly action: "review" | "openConversation";
  readonly disabled: boolean;
  readonly providerSettings: boolean;
} {
  if (input.conversationOpen) return { action: "review", disabled: false, providerSettings: false };
  return {
    action: "openConversation",
    disabled: !input.connected,
    providerSettings: input.needsProvider,
  };
}

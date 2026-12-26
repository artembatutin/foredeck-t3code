/**
 * What the idea page's footer button does. With no open conversation there is nothing to review
 * against, so it opens the conversation, which needs a connection; review and start needs none.
 */
export function ideaFooterState(input: {
  readonly conversationOpen: boolean;
  readonly connected: boolean;
}): { readonly action: "review" | "openConversation"; readonly disabled: boolean } {
  if (input.conversationOpen) return { action: "review", disabled: false };
  return { action: "openConversation", disabled: !input.connected };
}

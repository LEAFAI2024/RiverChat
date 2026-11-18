/** Only generation routes may admit a new-chat placeholder without an existing chat. */
export function isNewAgentChatRequest(endpoint: unknown, conversationId: unknown): boolean {
  return (
    !(typeof endpoint === 'string' && endpoint.toLowerCase() === 'resume') &&
    (conversationId == null || conversationId === '' || conversationId === 'new')
  );
}

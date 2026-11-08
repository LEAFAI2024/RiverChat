/** Await only the current request's existing conversation write; never create a second shell. */
const pending = new WeakMap<object, { conversationId: string; ready: Promise<unknown> }>();

export function bindPrivateEmailConversationPersistence(
  request: object | null | undefined,
  conversationId: string,
  ready: Promise<unknown>,
): void {
  if (!request) return;
  pending.set(request, { conversationId, ready });
}

export async function awaitPrivateEmailConversationPersistence(
  request: object,
  conversationId: string,
): Promise<void> {
  const binding = pending.get(request);
  if (!binding) return;
  if (binding.conversationId !== conversationId) throw new Error('EMAIL_ACCESS_DENIED');
  await binding.ready;
  // The caller must still read and validate the persisted owner/tenant/Project snapshot.
}

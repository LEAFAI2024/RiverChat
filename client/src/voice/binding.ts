export type VoiceContext = {
  principalId: string;
  groupId: string;
  conversationId: string;
  agentId: string | null;
  model: string;
  endpoint: string;
};

export function createVoiceBinding(context: VoiceContext, dispose: () => Promise<void>) {
  if (
    Object.entries(context).some(([key, value]) => {
      if (key === 'agentId') return context.endpoint === 'agents' ? !value?.trim() : value !== null;
      return !value?.trim();
    })
  ) {
    throw new Error('VOICE_CONTEXT_INCOMPLETE');
  }
  const captured = Object.freeze({ ...context });
  let active = true;
  let closing: Promise<void> | undefined;

  const matches = (current: VoiceContext) =>
    active &&
    captured.principalId === current.principalId &&
    captured.groupId === current.groupId &&
    captured.conversationId === current.conversationId &&
    captured.agentId === current.agentId &&
    captured.model === current.model &&
    captured.endpoint === current.endpoint;

  const close = () => {
    active = false;
    closing ??= Promise.resolve()
      .then(dispose)
      .catch((error: unknown) => {
        closing = undefined;
        throw error;
      });
    return closing;
  };

  return { context: captured, matches, close };
}

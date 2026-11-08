import { resolveAssistantScopeTarget } from './assistantScope';

it('waits for a reloaded conversation identity before selecting the target', async () => {
  let finish: (value: { conversationId: string; agent_id: string }) => void = () => {};
  const pending = new Promise<{ conversationId: string; agent_id: string }>((resolve) => {
    finish = resolve;
  });
  const resolved = jest.fn();
  const result = resolveAssistantScopeTarget('chat', 'master', undefined, () => pending).then(
    resolved,
  );
  await Promise.resolve();
  expect(resolved).not.toHaveBeenCalled();
  finish({ conversationId: 'chat', agent_id: 'staff' });
  await result;
  expect(resolved).toHaveBeenCalledWith('staff');
});
it('does not interpret a failed or missing identity as Master', async () => {
  await expect(
    resolveAssistantScopeTarget('chat', 'master', undefined, async () => {
      throw new Error('offline');
    }),
  ).rejects.toThrow('offline');
  await expect(
    resolveAssistantScopeTarget('chat', 'master', undefined, async () => null),
  ).rejects.toThrow('ASSISTANT_CONVERSATION_IDENTITY_UNAVAILABLE');
});
it('keeps an ordinary chat switch directed to Master only after verifying its identity', async () => {
  expect(
    await resolveAssistantScopeTarget(
      'chat',
      'master',
      { conversationId: 'chat' },
      async () => null,
    ),
  ).toBeNull();
});
it('rejects another chat cached under the wrong identity', async () => {
  await expect(
    resolveAssistantScopeTarget(
      'chat',
      'master',
      { conversationId: 'other', agent_id: 'staff' },
      async () => null,
    ),
  ).rejects.toThrow('ASSISTANT_CONVERSATION_IDENTITY_UNAVAILABLE');
});

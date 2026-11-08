import { resolveAssistantScopeTarget, selectedSpecialAgent } from './assistantScope';

describe('selected Special Agent identity', () => {
  const fixed = { conversationId: 'staff-room', agent_id: 'staff', leafFixedAssistant: true };
  it('selects only a verified fixed conversation matching the displayed route', () => {
    expect(selectedSpecialAgent('staff-room', fixed, 'master')).toBe('staff');
    expect(selectedSpecialAgent('staff-room', fixed, null)).toBe('staff');
    expect(selectedSpecialAgent('staff-room', fixed, 'new-master', 'staff-room')).toBeUndefined();
    expect(selectedSpecialAgent('next-room', fixed, 'master')).toBeUndefined();
    expect(selectedSpecialAgent('new', fixed, 'master')).toBeUndefined();
    expect(selectedSpecialAgent(undefined, fixed, 'master')).toBeUndefined();
  });
  it('does not select a shortcut for an ordinary chat using the same agent', () => {
    expect(
      selectedSpecialAgent('staff-room', { ...fixed, leafFixedAssistant: false }, 'master'),
    ).toBeUndefined();
    expect(
      selectedSpecialAgent('staff-room', { ...fixed, leafFixedAssistant: undefined }, 'master'),
    ).toBeUndefined();
  });
  it('does not guess while identity is loading or select Master as a Special Agent', () => {
    expect(selectedSpecialAgent('staff-room', undefined, 'master')).toBeUndefined();
    expect(selectedSpecialAgent('staff-room', fixed, undefined)).toBeUndefined();
    expect(
      selectedSpecialAgent('staff-room', { ...fixed, agent_id: 'master' }, 'master'),
    ).toBeUndefined();
  });
});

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

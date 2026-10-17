import { createVoiceBinding } from './binding';
import type { VoiceContext } from './binding';

const context: VoiceContext = {
  principalId: 'test-user',
  groupId: '764',
  conversationId: 'test-conversation',
  agentId: 'test-agent',
  model: 'test-model',
  endpoint: 'agents',
};

describe('voice context fencing', () => {
  it('accepts OpenAI without an Agent and rejects a fabricated Agent identity', () => {
    const openAI = { ...context, endpoint: 'openAI', agentId: null };
    const binding = createVoiceBinding(openAI, async () => {});
    expect(binding.matches(openAI)).toBe(true);
    expect(() => createVoiceBinding({ ...openAI, agentId: 'fake-agent' }, async () => {})).toThrow(
      'VOICE_CONTEXT_INCOMPLETE',
    );
  });
  it.each(Object.keys(context) as Array<keyof VoiceContext>)(
    'rejects events after %s changes',
    (key) => {
      const binding = createVoiceBinding(context, async () => {});
      expect(binding.matches(context)).toBe(true);
      expect(binding.matches({ ...context, [key]: 'changed' })).toBe(false);
    },
  );

  it('captures context rather than following mutable caller state', () => {
    const mutable = { ...context };
    const binding = createVoiceBinding(mutable, async () => {});
    mutable.groupId = 'other-group';
    expect(binding.context.groupId).toBe('764');
    expect(binding.matches(mutable)).toBe(false);
  });

  it.each(Object.keys(context) as Array<keyof VoiceContext>)(
    'rejects missing %s without inventing a binding',
    (key) => {
      expect(() => createVoiceBinding({ ...context, [key]: ' ' }, async () => {})).toThrow(
        'VOICE_CONTEXT_INCOMPLETE',
      );
    },
  );

  it('fences output immediately and disposes once despite repeated close', async () => {
    let releases = 0;
    const binding = createVoiceBinding(context, async () => {
      releases += 1;
    });
    const first = binding.close();
    expect(binding.matches(context)).toBe(false);
    expect(binding.close()).toBe(first);
    await first;
    expect(releases).toBe(1);
  });

  it('retries failed cleanup without reactivating the binding', async () => {
    const dispose = jest
      .fn()
      .mockRejectedValueOnce(new Error('CLEANUP_FAILED'))
      .mockResolvedValue(undefined);
    const binding = createVoiceBinding(context, async () => {
      await dispose();
    });
    await expect(binding.close()).rejects.toThrow('CLEANUP_FAILED');
    expect(binding.matches(context)).toBe(false);
    await binding.close();
    expect(binding.matches(context)).toBe(false);
    expect(dispose).toHaveBeenCalledTimes(2);
  });
});

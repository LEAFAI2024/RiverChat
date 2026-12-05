import type { PoolClient } from 'pg';
import type { WhatsAppSendAudit } from './sendAudit';
import { withWhatsAppDispatchFence } from './sendAudit';

const client = {} as PoolClient;
const fence = { clientRequestId: 'request-1', chatId: 'chat-1', startedAt: 'now' };

describe('withWhatsAppDispatchFence', () => {
  it('runs once after the native outbox fence and before the provider proceeds', async () => {
    const events: string[] = [];
    const audit: WhatsAppSendAudit = {
      onFence: async () => {
        events.push('native-fence');
      },
      onOutcome: async () => undefined,
    };
    const beforeExternalDispatch = jest.fn(async () => {
      events.push('hub-fence');
    });
    const wrapped = withWhatsAppDispatchFence(audit, beforeExternalDispatch);

    await wrapped.onFence(client, fence);
    await wrapped.beforeExternalDispatch?.();
    events.push('provider');

    expect(events).toEqual(['native-fence', 'hub-fence', 'provider']);
    expect(beforeExternalDispatch).toHaveBeenCalledTimes(1);
    await expect(wrapped.beforeExternalDispatch?.()).rejects.toMatchObject({
      code: 'WHATSAPP_CAPABILITY_DISPATCH_REPLAY',
    });
    expect(beforeExternalDispatch).toHaveBeenCalledTimes(1);
  });

  it('does not reach the Hub or provider if the native outbox fence rejects', async () => {
    const beforeExternalDispatch = jest.fn(async () => undefined);
    const wrapped = withWhatsAppDispatchFence(
      {
        onFence: async () => {
          throw new Error('NATIVE_FENCE_REJECTED');
        },
        onOutcome: async () => undefined,
      },
      beforeExternalDispatch,
    );

    await expect(wrapped.onFence(client, fence)).rejects.toThrow('NATIVE_FENCE_REJECTED');
    expect(beforeExternalDispatch).not.toHaveBeenCalled();
  });
});

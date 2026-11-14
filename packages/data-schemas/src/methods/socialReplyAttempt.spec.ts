import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createSocialReplyAttemptMethods } from './socialReplyAttempt';
import { tenantStorage } from '~/config/tenantContext';

it('allows only one attempt and does not reopen a sending or accepted delivery', async () => {
  const server = await MongoMemoryServer.create();
  const db = new mongoose.Mongoose();
  try {
    await db.connect(server.getUri(), { autoIndex: false });
    const methods = createSocialReplyAttemptMethods(db, async () => true);
    const key = {
      tenantId: 'tenant',
      ownerUserId: 'owner',
      deliveryId: 'delivery',
      requestHash: 'a'.repeat(64),
    };
    const run = <T>(fn: () => Promise<T>) => tenantStorage.run({ tenantId: 'tenant' }, fn);
    const outcomes = await Promise.all(
      Array.from({ length: 5 }, () => run(() => methods.begin(key))),
    );
    expect(outcomes.filter((value) => value === 'started')).toHaveLength(1);
    expect(outcomes.filter((value) => value === 'existing')).toHaveLength(4);
    expect(await run(() => methods.begin(key))).toBe('existing');
    expect(await run(() => methods.begin({ ...key, requestHash: 'b'.repeat(64) }))).toBe(
      'conflict',
    );
    const selector = {
      tenantId: key.tenantId,
      ownerUserId: key.ownerUserId,
      deliveryId: key.deliveryId,
    };
    expect(await run(() => methods.get(selector))).toMatchObject({ state: 'sending' });
    expect(await run(() => methods.markAccepted({ ...key, messageId: 'reply' }))).toBe('accepted');
    expect(await run(() => methods.get(selector))).toMatchObject({
      state: 'accepted',
      messageId: 'reply',
    });
    expect(await run(() => methods.begin(key))).toBe('existing');
    expect(await run(() => methods.markAccepted({ ...key, messageId: 'reply' }))).toBe('accepted');
    expect(await run(() => methods.markAccepted({ ...key, messageId: 'other' }))).toBe('conflict');
    const route = {
      sourceConversationId: 'master',
      targetConversationId: 'staff',
      responseMessageId: 'response',
      parentMessageId: 'parent',
      senderAgentId: 'a',
      recipientAgentId: 'b',
      leafSessionHash: 'c'.repeat(64),
    };
    const routed = { ...key, deliveryId: 'routed', route };
    expect(await run(() => methods.begin(routed))).toBe('started');
    expect(await run(() => methods.begin(routed))).toBe('existing');
    expect(
      await run(() =>
        methods.begin({ ...routed, route: { ...route, targetConversationId: 'other' } }),
      ),
    ).toBe('conflict');
    expect(
      await run(() => methods.markAccepted({ ...key, deliveryId: 'routed', messageId: 'hub' })),
    ).toBe('accepted');
    expect(
      await run(() =>
        methods.get({ tenantId: 'tenant', ownerUserId: 'owner', deliveryId: 'routed' }),
      ),
    ).toMatchObject({
      route,
      messageId: 'hub',
      state: 'accepted',
    });
    const concurrent = { ...key, deliveryId: 'two-results' };
    expect(await run(() => methods.begin(concurrent))).toBe('started');
    const results = await Promise.all([
      run(() => methods.markAccepted({ ...concurrent, messageId: 'first' })),
      run(() => methods.markAccepted({ ...concurrent, messageId: 'second' })),
    ]);
    expect(results.sort()).toEqual(['accepted', 'conflict']);
    await expect(
      tenantStorage.run({ tenantId: 'other' }, () => methods.begin(key)),
    ).rejects.toThrow('SOCIAL_REPLY_FORBIDDEN');
    const denied = createSocialReplyAttemptMethods(db, async () => false);
    await expect(run(() => denied.get(selector))).rejects.toThrow('SOCIAL_REPLY_FORBIDDEN');
    await expect(run(() => denied.begin({ ...key, deliveryId: 'denied' }))).rejects.toThrow(
      'SOCIAL_REPLY_FORBIDDEN',
    );
    await db.models.SocialReplyAttempt.collection.insertOne({
      ...key,
      deliveryId: 'corrupt',
      state: 'accepted',
    });
    const corrupt = { ...key, deliveryId: 'corrupt' };
    await expect(run(() => methods.begin(corrupt))).rejects.toThrow();
    await expect(
      run(() => methods.markAccepted({ ...corrupt, messageId: 'reply' })),
    ).rejects.toThrow();
  } finally {
    await db.disconnect();
    await server.stop();
  }
});

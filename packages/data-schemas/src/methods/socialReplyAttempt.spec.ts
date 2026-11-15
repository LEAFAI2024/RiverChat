import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createSocialReplyAttemptMethods } from './socialReplyAttempt';
import { tenantStorage } from '~/config/tenantContext';

it('reopens only a delivery proved not sent, and keeps sending or accepted deliveries closed', async () => {
  const server = await MongoMemoryServer.create();
  const db = new mongoose.Mongoose();
  try {
    await db.connect(server.getUri(), { autoIndex: false });
    const methods = createSocialReplyAttemptMethods(
      db,
      async () => true,
      async () => true,
      async () => true,
    );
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
    expect(await run(() => methods.markNotSent(key))).toBe('released');
    expect(await run(() => methods.get(selector))).toMatchObject({ state: 'not_sent' });
    const retryOutcomes = await Promise.all(
      Array.from({ length: 5 }, () => run(() => methods.begin(key))),
    );
    expect(retryOutcomes.filter((value) => value === 'started')).toHaveLength(1);
    expect(retryOutcomes.filter((value) => value === 'existing')).toHaveLength(4);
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
    const routeSelector = {
      tenantId: 'tenant',
      senderAgentId: 'a',
      recipientAgentId: 'b',
      responseMessageId: 'response',
    };
    const routed = { ...key, deliveryId: 'routed', route };
    expect(await run(() => methods.begin(routed))).toBe('started');
    expect(await run(() => methods.markNotSent(routed))).toBe('released');
    expect(await run(() => methods.findRoute(routeSelector))).toBeNull();
    expect(await run(() => methods.begin(routed))).toBe('started');
    expect(await run(() => methods.begin(routed))).toBe('existing');
    const noLookup = createSocialReplyAttemptMethods(db, async () => true);
    await expect(run(() => noLookup.findRoute(routeSelector))).rejects.toThrow(
      'SOCIAL_REPLY_FORBIDDEN',
    );
    await expect(
      run(() => methods.begin({ ...routed, ownerUserId: 'other', deliveryId: 'other' })),
    ).rejects.toThrow();
    expect(
      await run(() =>
        methods.begin({ ...routed, route: { ...route, targetConversationId: 'other' } }),
      ),
    ).toBe('conflict');
    expect(
      await run(() => methods.markAccepted({ ...key, deliveryId: 'routed', messageId: 'hub' })),
    ).toBe('accepted');
    expect(await run(() => methods.findRoute(routeSelector))).toMatchObject({
      state: 'accepted',
      messageId: 'hub',
      route,
    });
    const pin = { ...selector, deliveryId: 'routed', messageId: 'hub' };
    const noPinAuthorization = createSocialReplyAttemptMethods(
      db,
      async () => true,
      async () => true,
    );
    await expect(
      run(() => noPinAuthorization.pinReceiveParent({ ...pin, parentMessageId: 'unverified' })),
    ).rejects.toThrow('SOCIAL_REPLY_FORBIDDEN');
    const pinned = await Promise.all([
      run(() => methods.pinReceiveParent({ ...pin, parentMessageId: 'parent-a' })),
      run(() => methods.pinReceiveParent({ ...pin, parentMessageId: 'parent-b' })),
    ]);
    expect(pinned[0]).toBe(pinned[1]);
    expect(['parent-a', 'parent-b']).toContain(pinned[0]);
    expect(
      await run(() => methods.clearReceiveParent({ ...pin, parentMessageId: pinned[0] })),
    ).toBe(true);
    expect(
      await run(() =>
        methods.get({ tenantId: 'tenant', ownerUserId: 'owner', deliveryId: 'routed' }),
      ),
    ).not.toHaveProperty('receiveParentMessageId');
    expect(
      await run(() => methods.clearReceiveParent({ ...pin, parentMessageId: 'stale-parent' })),
    ).toBe(false);
    expect(await run(() => methods.pinReceiveParent({ ...pin, parentMessageId: 'parent-c' }))).toBe(
      'parent-c',
    );
    await expect(
      run(() =>
        methods.pinReceiveParent({ ...pin, messageId: 'wrong', parentMessageId: 'parent' }),
      ),
    ).rejects.toThrow('SOCIAL_REPLY_PARENT_UNAVAILABLE');
    const collection = db.models.SocialReplyAttempt.collection;
    const originalCreateIndex = collection.createIndex.bind(collection);
    const indexFailure = jest
      .spyOn(collection, 'createIndex')
      .mockImplementation(async (fields, options) => {
        if (options?.name === 'social_chat_route_unique') throw new Error('index creation denied');
        return originalCreateIndex(fields, options);
      });
    await expect(run(() => methods.findRoute(routeSelector))).rejects.toThrow(
      'index creation denied',
    );
    const legacy = { ...key, deliveryId: 'legacy-after-index-failure' };
    expect(await run(() => methods.begin(legacy))).toBe('started');
    expect(await run(() => methods.markAccepted({ ...legacy, messageId: 'legacy-hub' }))).toBe(
      'accepted',
    );
    indexFailure.mockRestore();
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
    await expect(
      run(() => denied.clearReceiveParent({ ...pin, parentMessageId: 'parent-c' })),
    ).rejects.toThrow('SOCIAL_REPLY_FORBIDDEN');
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

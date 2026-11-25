import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import {
  createAgentMessageFenceErasureMethods,
  createAgentMessageFenceRecoveryMethods,
  createAgentMessageFenceMethods,
} from './agentMessageFence';
import { createOpenIMAgentChatSendPort } from '../../../api/src/social/openIMAgentSend';
import { prepareAgentTriggerDelivery } from '../../../api/src/agents/triggers/delivery';
import { createAgentMessageFenceHost } from '../../../api/src/social/messageFenceHost';
import { createOpenIMRecoveryWorker } from '../../../api/src/social/openIMRecovery';
import { createOpenIMContinuation } from '../../../api/src/social/continuation';
import { createAgentMessageTool } from '../../../api/src/social/messageTool';
import { createAgentTriggerDeliveryMethods } from './triggerDelivery';
import { tenantStorage } from '~/config/tenantContext';
import { createModels } from '../models';

const run = <T>(fn: () => Promise<T>) => tenantStorage.run({ tenantId: 'tenant' }, fn);
const allow = async () => true;

it('two recovery workers enqueue one durable continuation for the same pending message', async () => {
  const server = await MongoMemoryServer.create();
  const db = new mongoose.Mongoose();
  try {
    await db.connect(server.getUri(), { autoIndex: false });
    createModels(db);
    const owner = new db.Types.ObjectId().toString();
    const fence = createAgentMessageFenceMethods(db, allow, allow);
    await run(() =>
      fence.reserve(
        {
          tenantId: 'tenant',
          ownerUserId: owner,
          conversationId: 'conversation',
          turnId: 'turn',
          senderAgentId: 'master',
          recipientAgentId: 'staff',
          payloadHmac: 'a'.repeat(64),
        },
        'c'.repeat(64),
        'client-1',
      ),
    );
    const recovery = createAgentMessageFenceRecoveryMethods(db, allow);
    const trigger = createAgentTriggerDeliveryMethods(db);
    await trigger.ensureAgentTriggerDeliveryIndexes();
    const selector = { tenantId: 'tenant', recipientAgentId: 'staff' };
    expect(
      await run(() => recovery.bindReceived(selector, owner, 'master', 'client-1', 'sdk-1')),
    ).toBe('bound');
    expect(
      await run(() => recovery.bindReceived(selector, owner, 'master', 'client-1', 'sdk-1')),
    ).toBe('bound');
    expect(
      await run(() => recovery.bindReceived(selector, owner, 'master', 'client-1', 'sdk-other')),
    ).toBe('conflict');
    expect(
      await run(() => recovery.bindReceived(selector, owner, 'master', 'not-found', 'sdk-1')),
    ).toBe('missing');
    expect((await run(() => recovery.listPending(selector, undefined, 10)))[0].sdkClientMsgID).toBe(
      'sdk-1',
    );
    const event = {
      tenantId: 'tenant',
      ownerUserId: owner,
      agentId: 'staff',
      senderAgentId: 'master',
      correlationId: 'client-1',
      sourceHash: 'b'.repeat(64),
      conversationId: 'conversation',
      parentMessageId: 'parent',
      messageId: 'server',
      occurredAt: 1000,
      body: 'hello',
    };
    let arrivals = 0;
    let unblock!: () => void;
    const both = new Promise<void>((resolve) => {
      unblock = resolve;
    });
    const make = () =>
      createOpenIMRecoveryWorker({
        tenantId: 'tenant',
        recipientAgentId: 'staff',
        pageSize: 10,
        list: (after, limit) => run(() => recovery.listPending(selector, after, limit)),
        lookup: async () => {
          arrivals++;
          if (arrivals === 2) unblock();
          await both;
          return event;
        },
        receive: async (message) => {
          await trigger.enqueueAgentTriggerDelivery(
            prepareAgentTriggerDelivery(createOpenIMContinuation(message)),
          );
        },
        complete: (row) =>
          run(() => recovery.complete(selector, row.reservationId, row.clientMsgID)),
        onUnconfirmed: () => {},
      });
    await Promise.all([make().scan(), make().scan()]);
    expect(await db.models.AgentTriggerDelivery.collection.countDocuments({})).toBe(1);
    expect(await run(() => recovery.listPending(selector, undefined, 10))).toHaveLength(0);
  } finally {
    await db.disconnect();
    await server.stop();
  }
});

it('deduplicates a replay when the trigger was persisted before the recovery receipt', async () => {
  const server = await MongoMemoryServer.create();
  const db = new mongoose.Mongoose();
  try {
    await db.connect(server.getUri(), { autoIndex: false });
    createModels(db);
    const methods = createAgentTriggerDeliveryMethods(db);
    await methods.ensureAgentTriggerDeliveryIndexes();
    const event = {
      tenantId: 'tenant',
      ownerUserId: new db.Types.ObjectId().toString(),
      agentId: 'staff',
      senderAgentId: 'master',
      correlationId: 'client',
      sourceHash: 'a'.repeat(64),
      conversationId: 'conversation',
      parentMessageId: 'parent',
      messageId: 'server',
      occurredAt: 1000,
      body: 'hello',
    };
    const first = prepareAgentTriggerDelivery(createOpenIMContinuation(event));
    const replay = prepareAgentTriggerDelivery(createOpenIMContinuation(event));
    expect((await methods.enqueueAgentTriggerDelivery(first)).replayed).toBe(false);
    expect((await methods.enqueueAgentTriggerDelivery(replay)).replayed).toBe(true);
    expect(
      await db.models.AgentTriggerDelivery.collection.countDocuments({
        deliveryKey: first.deliveryKey,
      }),
    ).toBe(1);
  } finally {
    await db.disconnect();
    await server.stop();
  }
});

it('keeps a busy message pending across worker restart and completes it once accepted', async () => {
  const server = await MongoMemoryServer.create();
  const db = new mongoose.Mongoose();
  try {
    await db.connect(server.getUri(), { autoIndex: false });
    const store = createAgentMessageFenceMethods(db, allow, allow);
    const key = {
      tenantId: 'tenant',
      ownerUserId: 'owner',
      conversationId: 'conversation',
      turnId: 'turn',
      senderAgentId: 'master',
      recipientAgentId: 'staff',
      payloadHmac: 'a'.repeat(64),
    };
    await run(() => store.reserve(key, 'c'.repeat(64), 'client-1'));
    const recovery = createAgentMessageFenceRecoveryMethods(db, allow);
    const selector = { tenantId: 'tenant', recipientAgentId: 'staff' };
    let busy = true;
    const receive = jest.fn(async () => {
      if (busy) throw new Error('SOCIAL_CHAT_BUSY');
    });
    const make = () =>
      createOpenIMRecoveryWorker({
        tenantId: 'tenant',
        recipientAgentId: 'staff',
        pageSize: 10,
        list: (after, limit) => run(() => recovery.listPending(selector, after, limit)),
        lookup: async (row) => (row.clientMsgID === 'client-1' ? 'message' : null),
        receive,
        complete: (row) =>
          run(() => recovery.complete(selector, row.reservationId, row.clientMsgID)),
        onUnconfirmed: () => {},
      });
    await make().scan();
    expect(await run(() => recovery.listPending(selector, undefined, 10))).toHaveLength(1);
    busy = false;
    await make().scan();
    expect(await run(() => recovery.listPending(selector, undefined, 10))).toHaveLength(0);
    await make().scan();
    expect(receive).toHaveBeenCalledTimes(2);
  } finally {
    await db.disconnect();
    await server.stop();
  }
});

it('paginates only authorized pending receiver records and completes an exact reservation', async () => {
  const server = await MongoMemoryServer.create();
  const db = new mongoose.Mongoose();
  try {
    await db.connect(server.getUri(), { autoIndex: false });
    const store = createAgentMessageFenceMethods(db, allow, allow);
    const key = {
      tenantId: 'tenant',
      ownerUserId: 'owner',
      conversationId: 'conversation',
      turnId: 'turn',
      senderAgentId: 'master',
      recipientAgentId: 'staff',
      payloadHmac: 'a'.repeat(64),
    };
    await run(() => store.reserve(key, 'c'.repeat(64), 'client-1'));
    await run(() =>
      store.reserve({ ...key, payloadHmac: 'b'.repeat(64) }, 'c'.repeat(64), 'client-2'),
    );
    await run(() =>
      store.reserve({ ...key, recipientAgentId: 'other' }, 'c'.repeat(64), 'client-3'),
    );
    const recovery = createAgentMessageFenceRecoveryMethods(
      db,
      async (selector) => selector.recipientAgentId === 'staff',
    );
    const selector = { tenantId: 'tenant', recipientAgentId: 'staff' };
    const first = await run(() => recovery.listPending(selector, undefined, 1));
    const second = await run(() => recovery.listPending(selector, first[0].cursor, 1));
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
    expect(new Set([first[0].clientMsgID, second[0].clientMsgID])).toEqual(
      new Set(['client-1', 'client-2']),
    );
    expect(await run(() => recovery.complete(selector, first[0].reservationId, 'wrong'))).toBe(
      false,
    );
    expect(
      await run(() => recovery.complete(selector, first[0].reservationId, first[0].clientMsgID)),
    ).toBe(true);
    expect(
      await run(() => recovery.complete(selector, first[0].reservationId, first[0].clientMsgID)),
    ).toBe(true);
    expect(
      (await run(() => recovery.listPending(selector, undefined, 10))).map(
        (row) => row.clientMsgID,
      ),
    ).toEqual([second[0].clientMsgID]);
    await expect(
      run(() => recovery.listPending({ ...selector, recipientAgentId: 'other' }, undefined, 10)),
    ).rejects.toThrow('AGENT_MESSAGE_RECOVERY_FORBIDDEN');
  } finally {
    await db.disconnect();
    await server.stop();
  }
});

it('fences unknown and accepted sends across process, tool-call ID and key changes', async () => {
  const server = await MongoMemoryServer.create();
  const db = new mongoose.Mongoose();
  const transport = jest.fn().mockRejectedValue(new Error('network unavailable'));
  try {
    await db.connect(server.getUri(), { autoIndex: false });
    const newTool = (signingKey = 'ab'.repeat(32)) => {
      const reserveMessage = createAgentMessageFenceHost({
        tenantId: 'tenant',
        ownerUserId: 'owner',
        conversationId: 'conversation',
        senderAgentId: 'agent_master',
        signingKey,
        authorize: allow,
        inOwnerScope: async (_user, _tenant, fn) => fn(),
        createStore: (authorize, authorizeRelease) =>
          createAgentMessageFenceMethods(db, authorize, authorizeRelease),
      });
      return createAgentMessageTool(
        createOpenIMAgentChatSendPort({
          tenantId: 'tenant',
          senderAgentId: 'agent_master',
          turnId: 'turn',
          isSocialAgentTrigger: false,
          getAgentTenantId: async () => 'tenant',
          findAgentsByName: async () => [{ id: 'agent_staff', name: 'Staff', tenantId: 'tenant' }],
          authorizeAgentResource: allow,
          reserveMessage,
          send: transport,
        }),
        'agent_master',
      );
    };
    const invoke = (id: string, signingKey?: string, message = 'Hello') =>
      run(() =>
        newTool(signingKey).invoke({
          type: 'tool_call',
          name: 'send_agent_message',
          id,
          args: { recipient: 'Staff', message },
        }),
      );
    expect((await invoke('call-1')).content).toBe(JSON.stringify({ status: 'unknown' }));
    expect((await invoke('call-2')).content).toBe(JSON.stringify({ status: 'unknown' }));
    expect((await invoke('call-3', 'cd'.repeat(32))).content).toBe(
      JSON.stringify({ status: 'unknown' }),
    );
    expect(transport).toHaveBeenCalledTimes(1);
    transport.mockImplementation(async (message) => ({
      serverMsgID: 'server',
      clientMsgID: message.clientMsgID,
    }));
    expect((await invoke('call-4', undefined, 'Other')).content).toBe(
      JSON.stringify({ status: 'accepted' }),
    );
    expect((await invoke('call-5', undefined, 'Other')).content).toBe(
      JSON.stringify({ status: 'unknown' }),
    );
    expect(transport).toHaveBeenCalledTimes(2);
    const rows = await db.models.AgentMessageFence.collection.find().toArray();
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.clientMsgID).sort()).toEqual(
      transport.mock.calls.map(([message]) => message.clientMsgID).sort(),
    );
    expect(JSON.stringify(rows)).not.toContain('Hello');
  } finally {
    await db.disconnect();
    await server.stop();
  }
});

it('only releases an authorized matching reservation', async () => {
  const server = await MongoMemoryServer.create();
  const db = new mongoose.Mongoose();
  try {
    await db.connect(server.getUri(), { autoIndex: false });
    const first = createAgentMessageFenceMethods(db, allow, allow);
    const denied = createAgentMessageFenceMethods(db, allow, async () => false);
    const key = {
      tenantId: 'tenant',
      ownerUserId: 'owner',
      conversationId: 'conversation',
      turnId: 'turn',
      senderAgentId: 'master',
      recipientAgentId: 'staff',
      payloadHmac: 'a'.repeat(64),
    };
    const fingerprint = 'c'.repeat(64);
    const reserved = await run(() => first.reserve(key, fingerprint, 'client-1'));
    if (reserved.status !== 'reserved') throw new Error('expected reservation');
    await expect(run(() => denied.release(key, reserved.reservationId))).rejects.toThrow(
      'AGENT_MESSAGE_FENCE_FORBIDDEN',
    );
    expect(await run(() => first.release(key, reserved.reservationId))).toBe(true);
    const next = await run(() => first.reserve(key, fingerprint, 'client-2'));
    expect(next.status).toBe('reserved');
    expect(await run(() => first.release(key, reserved.reservationId))).toBe(false);
    expect(await run(() => first.reserve(key, fingerprint, 'client-3'))).toEqual({
      status: 'unconfirmed',
    });
  } finally {
    await db.disconnect();
    await server.stop();
  }
});

it('erases only the authorized target owner’s fence and epoch records', async () => {
  const server = await MongoMemoryServer.create();
  const db = new mongoose.Mongoose();
  try {
    await db.connect(server.getUri(), { autoIndex: false });
    const store = createAgentMessageFenceMethods(db, allow, allow);
    const key = {
      tenantId: 'tenant',
      ownerUserId: 'owner',
      conversationId: 'conversation',
      turnId: 'turn',
      senderAgentId: 'master',
      recipientAgentId: 'staff',
      payloadHmac: 'a'.repeat(64),
    };
    await run(() => store.reserve(key, 'c'.repeat(64), 'client-1'));
    await run(() => store.reserve({ ...key, ownerUserId: 'other' }, 'c'.repeat(64), 'client-2'));
    const cleanup = createAgentMessageFenceErasureMethods(db);
    await expect(
      tenantStorage.run({ tenantId: 'tenant', userId: 'other' }, () =>
        cleanup.deleteAllAgentMessageFencesForUser('owner'),
      ),
    ).rejects.toThrow('AGENT_MESSAGE_FENCE_ERASURE_FORBIDDEN');
    await tenantStorage.run({ tenantId: 'tenant', userId: 'owner' }, () =>
      cleanup.deleteAllAgentMessageFencesForUser('owner'),
    );
    expect(
      await db.models.AgentMessageFence.collection.countDocuments({ ownerUserId: 'owner' }),
    ).toBe(0);
    expect(
      await db.models.AgentMessageFenceEpoch.collection.countDocuments({ ownerUserId: 'owner' }),
    ).toBe(0);
    expect(
      await db.models.AgentMessageFence.collection.countDocuments({ ownerUserId: 'other' }),
    ).toBe(1);
    expect(
      await db.models.AgentMessageFenceEpoch.collection.countDocuments({ ownerUserId: 'other' }),
    ).toBe(1);
  } finally {
    await db.disconnect();
    await server.stop();
  }
});

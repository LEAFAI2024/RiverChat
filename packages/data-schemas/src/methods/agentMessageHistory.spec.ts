import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type {
  AgentMessageHistoryScope,
  AgentMessageHistoryPrepareInput,
} from './agentMessageHistory';
import type { AgentMessageHistoryEntry } from '~/types/message';
import { AGENT_CHECKPOINT_DELETION_COLLECTION } from './agentConversationDeletion';
import { createAgentMessageHistoryMethods } from './agentMessageHistory';
import { tenantStorage } from '~/config/tenantContext';
import { createMessageMethods } from './message';
import { createModels } from '../models';

jest.mock('~/config/winston', () => ({
  error: jest.fn(),
  warn: jest.fn(),
  info: jest.fn(),
  debug: jest.fn(),
}));
jest.mock('~/config/meiliLogger', () => ({
  error: jest.fn(),
  warn: jest.fn(),
  info: jest.fn(),
  debug: jest.fn(),
}));

let server: MongoMemoryServer;
let db: InstanceType<typeof mongoose.Mongoose>;
const run = <T>(fn: () => T) => tenantStorage.run({ tenantId: 'tenant' }, fn);
beforeAll(async () => {
  server = await MongoMemoryServer.create();
  db = new mongoose.Mongoose();
  await db.connect(server.getUri());
  createModels(db);
  await run(() => db.models.Message.createIndexes());
});
afterAll(async () => {
  await db.disconnect();
  await server.stop();
});

async function fixture() {
  const scope: AgentMessageHistoryScope = {
    ownerUserId: new db.Types.ObjectId().toString(),
    tenantId: 'tenant',
    conversationId: randomUUID(),
    responseMessageId: randomUUID(),
    parentMessageId: randomUUID(),
    senderAgentId: 'agent_staff',
  };
  const methods = createMessageMethods(db);
  const history = createAgentMessageHistoryMethods(db);
  await run(async () => {
    await db.models.Conversation.create({
      endpoint: 'agents',
      conversationId: scope.conversationId,
      user: scope.ownerUserId,
      agent_id: scope.senderAgentId,
    });
    await methods.saveMessage(
      { userId: scope.ownerUserId },
      {
        messageId: scope.parentMessageId,
        conversationId: scope.conversationId,
        text: 'Synthetic task.',
        isCreatedByUser: true,
      },
    );
    await methods.saveMessage(
      { userId: scope.ownerUserId },
      {
        messageId: scope.responseMessageId,
        conversationId: scope.conversationId,
        parentMessageId: scope.parentMessageId,
        text: '',
        content: [],
        isCreatedByUser: false,
      },
    );
    expect(await db.models.Message.countDocuments({ user: scope.ownerUserId })).toBe(2);
  });
  const input: AgentMessageHistoryPrepareInput = {
    ...scope,
    toolCallId: 'call-1',
    clientMsgID: randomUUID(),
    recipientAgentId: 'agent_master',
    recipient: 'Master Agent',
    message: ' exact synthetic\nresult ',
  };
  const row = () =>
    run(() =>
      db.models.Message.findOne({ user: scope.ownerUserId, messageId: scope.responseMessageId })
        .select('+agentMessageHistory')
        .lean<{ content?: unknown[]; agentMessageHistory?: AgentMessageHistoryEntry[] } | null>(),
    );
  const finalize = (content: unknown[]) =>
    run(() =>
      methods.saveMessage(
        { userId: scope.ownerUserId },
        {
          messageId: scope.responseMessageId,
          conversationId: scope.conversationId,
          parentMessageId: scope.parentMessageId,
          isCreatedByUser: false,
          text: 'Work complete.',
          content,
        },
        { requireExistingMessage: true },
      ),
    );
  return { scope, input, history, row, finalize };
}

it('persists one exact body before transport and preserves an accepted receipt across stale terminal saves', async () => {
  const f = await fixture();
  await run(async () => {
    expect(await f.history.prepareAgentMessageHistory(f.input)).toEqual({ status: 'prepared' });
    const before = await f.row();
    expect(before?.content).toHaveLength(1);
    expect(before?.content?.[0]).toMatchObject({
      tool_call: {
        output: '{"status":"unknown","code":"SEND_OUTCOME_UNCONFIRMED"}',
        runStepStatus: 'running',
      },
    });
    expect(JSON.stringify(before?.content)).toContain('exact synthetic');
    expect(JSON.stringify(before?.agentMessageHistory)).not.toContain('exact synthetic');
    expect(
      await f.history.settleAgentMessageHistory({ ...f.input, output: '{"status":"accepted"}' }),
    ).toEqual({ status: 'settled' });
    const saved = await f.finalize([]);
    expect(saved?.content).toHaveLength(1);
    expect(saved?.content?.[0]).toMatchObject({
      tool_call: {
        args: JSON.stringify({ recipient: f.input.recipient, message: f.input.message }),
        output: '{"status":"accepted"}',
        runStepStatus: 'completed',
      },
    });
    expect(
      await db.models.Message.findOne({ messageId: f.scope.responseMessageId }).lean<{
        content?: unknown[];
        agentMessageHistory?: AgentMessageHistoryEntry[];
      } | null>(),
    ).not.toHaveProperty('agentMessageHistory');
  });
});

it('allows only one concurrent prepare and refuses payload collisions', async () => {
  const f = await fixture();
  await run(async () => {
    const results = await Promise.all([
      f.history.prepareAgentMessageHistory(f.input),
      f.history.prepareAgentMessageHistory(f.input),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual(['existing', 'prepared']);
    expect((await f.row())?.content).toHaveLength(1);
    await expect(
      f.history.prepareAgentMessageHistory({ ...f.input, message: 'Different payload' }),
    ).rejects.toThrow('COLLISION');
  });
});

it('preserves both distinct concurrent sends and their separately settled results', async () => {
  const f = await fixture();
  const other = {
    ...f.input,
    toolCallId: 'call-2',
    clientMsgID: randomUUID(),
    message: 'Second result',
  };
  await run(async () => {
    await Promise.all([
      f.history.prepareAgentMessageHistory(f.input),
      f.history.prepareAgentMessageHistory(other),
    ]);
    await Promise.all([
      f.history.settleAgentMessageHistory({ ...f.input, output: '{"status":"accepted"}' }),
      f.history.settleAgentMessageHistory({ ...other, output: '{"status":"unknown"}' }),
    ]);
    await f.finalize([{ type: 'text', text: 'Finished work.' }]);
    const stored = await f.row();
    expect(stored?.content).toHaveLength(3);
    expect(stored?.content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tool_call: expect.objectContaining({ output: '{"status":"accepted"}' }),
        }),
      ]),
    );
    expect(
      stored?.agentMessageHistory?.map((entry: { state: string }) => entry.state).sort(),
    ).toEqual(['accepted', 'unknown']);
  });
});

it('keeps an unresolved prepared call incomplete rather than accepting a stale model-authored output', async () => {
  const f = await fixture();
  await run(async () => {
    await f.history.prepareAgentMessageHistory(f.input);
    const content = (await f.row())?.content ?? [];
    const stale = JSON.parse(JSON.stringify(content));
    stale[0].tool_call.output = '{"status":"accepted"}';
    stale[0].tool_call.runStepStatus = 'completed';
    await f.finalize(stale);
    expect((await f.row())?.content?.[0]).toMatchObject({
      tool_call: { runStepStatus: 'running' },
    });
    expect(JSON.stringify((await f.row())?.content)).not.toContain('accepted');
  });
});

it('retains unknown results across a new factory and never offers a second prepare', async () => {
  const f = await fixture();
  await run(async () => {
    await f.history.prepareAgentMessageHistory(f.input);
    await f.history.settleAgentMessageHistory({ ...f.input, output: '{"status":"unknown"}' });
    expect(await createAgentMessageHistoryMethods(db).prepareAgentMessageHistory(f.input)).toEqual({
      status: 'existing',
      output: '{"status":"unknown"}',
    });
    expect(
      await f.history.settleAgentMessageHistory({ ...f.input, output: '{"status":"accepted"}' }),
    ).toEqual({ status: 'settled' });
    await expect(
      f.history.settleAgentMessageHistory({ ...f.input, output: '{"status":"unknown"}' }),
    ).rejects.toThrow('SETTLE_CONFLICT');
    await expect(
      f.history.settleAgentMessageHistory({ ...f.input, output: '{"status":"not_sent"}' }),
    ).rejects.toThrow('SETTLE_CONFLICT');
  });
});

it('accepts equivalent JSON argument serialization but refuses a changed body on the same call', async () => {
  const f = await fixture();
  await run(async () => {
    await f.history.prepareAgentMessageHistory(f.input);
    const row = await f.row();
    const snapshot = JSON.parse(JSON.stringify(row?.content));
    snapshot[0].tool_call.args = JSON.stringify(
      { message: f.input.message, recipient: f.input.recipient },
      null,
      2,
    );
    await expect(f.finalize(snapshot)).resolves.toBeTruthy();
    snapshot[0].tool_call.args = JSON.stringify({
      message: 'Changed body',
      recipient: f.input.recipient,
    });
    await expect(f.finalize(snapshot)).rejects.toThrow('COLLISION');
  });
});

it('does not let a terminal save racing with settlement lose the canonical receipt', async () => {
  const f = await fixture();
  await run(async () => {
    await f.history.prepareAgentMessageHistory(f.input);
    await Promise.all([
      f.history.settleAgentMessageHistory({ ...f.input, output: '{"status":"accepted"}' }),
      f.finalize([{ type: 'text', text: 'Finished' }]),
    ]);
    expect((await f.row())?.content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tool_call: expect.objectContaining({ output: '{"status":"accepted"}' }),
        }),
      ]),
    );
  });
});

it('refuses ordinary callers writing server-private send metadata', async () => {
  const f = await fixture();
  const messages = createMessageMethods(db);
  await run(async () => {
    await expect(
      messages.saveMessage(
        { userId: f.scope.ownerUserId },
        {
          messageId: f.scope.responseMessageId,
          conversationId: f.scope.conversationId,
          isCreatedByUser: false,
          agentMessageHistory: [],
        },
      ),
    ).rejects.toThrow('WRITE_UNAUTHORIZED');
    const forged = {
      messageId: f.scope.responseMessageId,
      conversationId: f.scope.conversationId,
      'agentMessageHistory.0.state': 'accepted',
    };
    await expect(messages.updateMessage(f.scope.ownerUserId, forged)).rejects.toThrow(
      'WRITE_UNAUTHORIZED',
    );
    await f.history.prepareAgentMessageHistory(f.input);
    const content = JSON.parse(JSON.stringify((await f.row())?.content));
    content[0].tool_call.output = '{"status":"accepted"}';
    content[0].tool_call.runStepStatus = 'completed';
    await messages.updateMessage(f.scope.ownerUserId, {
      messageId: f.scope.responseMessageId,
      conversationId: f.scope.conversationId,
      content,
    });
    expect(JSON.stringify((await f.row())?.content)).not.toContain('accepted');
  });
});

it('preserves receipts during bulk import and refuses terminal identity changes', async () => {
  const f = await fixture();
  const methods = createMessageMethods(db);
  await run(async () => {
    await f.history.prepareAgentMessageHistory(f.input);
    await f.history.settleAgentMessageHistory({ ...f.input, output: '{"status":"accepted"}' });
    await methods.bulkSaveMessages([
      {
        messageId: f.scope.responseMessageId,
        conversationId: f.scope.conversationId,
        parentMessageId: f.scope.parentMessageId,
        user: f.scope.ownerUserId,
        isCreatedByUser: false,
        content: [],
      },
    ]);
    expect((await f.row())?.content).toHaveLength(1);
    expect((await f.row())?.agentMessageHistory?.[0].state).toBe('accepted');
    const wrong = await methods.saveMessage(
      { userId: f.scope.ownerUserId },
      {
        messageId: f.scope.responseMessageId,
        conversationId: randomUUID(),
        parentMessageId: f.scope.parentMessageId,
        isCreatedByUser: false,
        content: [],
      },
      { requireExistingMessage: true },
    );
    expect(wrong).toBeNull();
    expect((await f.row())?.content).toHaveLength(1);
  });
});

it('does not upsert a missing or deleted response during prepare, settle, or terminal merge', async () => {
  const f = await fixture();
  await run(async () => {
    await db.models.Message.deleteOne({ messageId: f.scope.responseMessageId });
    expect(await f.history.prepareAgentMessageHistory(f.input)).toEqual({ status: 'unavailable' });
    expect(
      await f.history.settleAgentMessageHistory({ ...f.input, output: '{"status":"unknown"}' }),
    ).toEqual({ status: 'unavailable' });
    expect(await f.finalize([])).toBeNull();
    expect(await f.row()).toBeNull();
    expect(await f.history.finalizeAgentMessageHistory(f.scope)).toEqual({ status: 'unavailable' });
  });
});

it('finalizes unresolved actions idempotently and accepts a verified late receipt without downgrading it', async () => {
  const f = await fixture();
  await run(async () => {
    await f.history.prepareAgentMessageHistory(f.input);
    expect(await f.history.finalizeAgentMessageHistory(f.scope)).toEqual({ status: 'finalized' });
    expect(await f.history.finalizeAgentMessageHistory(f.scope)).toEqual({ status: 'finalized' });
    expect((await f.row())?.content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tool_call: expect.objectContaining({
            output: '{"status":"unknown","code":"SEND_OUTCOME_UNCONFIRMED"}',
            runStepStatus: 'completed',
          }),
        }),
      ]),
    );
    await Promise.all([
      f.history.settleAgentMessageHistory({ ...f.input, output: '{"status":"accepted"}' }),
      f.history.finalizeAgentMessageHistory(f.scope),
    ]);
    expect((await f.row())?.agentMessageHistory?.[0].state).toBe('accepted');
    expect(await f.history.finalizeAgentMessageHistory(f.scope)).toEqual({ status: 'finalized' });
    expect((await f.row())?.agentMessageHistory?.[0].state).toBe('accepted');
  });
});

it('refuses foreign identities, deletion markers and caller-written receipt metadata', async () => {
  const f = await fixture();
  await run(async () => {
    for (const mismatch of [
      { ownerUserId: 'foreign' },
      { responseMessageId: randomUUID() },
      { conversationId: randomUUID() },
      { senderAgentId: 'agent_other' },
      { parentMessageId: randomUUID() },
    ])
      expect(await f.history.prepareAgentMessageHistory({ ...f.input, ...mismatch })).toEqual({
        status: 'unavailable',
      });
    await expect(
      f.history.prepareAgentMessageHistory({ ...f.input, tenantId: 'foreign' }),
    ).rejects.toThrow('SCOPE_MISMATCH');
    await db.connection.db!.collection(AGENT_CHECKPOINT_DELETION_COLLECTION).insertOne({
      userId: f.scope.ownerUserId,
      threadId: f.scope.conversationId,
      tenantId: 'tenant',
    });
    expect(await f.history.prepareAgentMessageHistory(f.input)).toEqual({ status: 'unavailable' });
    await expect(f.finalize([])).rejects.toThrow('DELETING');
  });
});

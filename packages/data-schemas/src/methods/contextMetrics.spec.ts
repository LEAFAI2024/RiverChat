import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { tenantStorage, runAsSystem } from '~/config/tenantContext';
import { createContextMetricsMethods } from './contextMetrics';
import { resetTenantStrictCache } from '~/tenant/policy';
import { createMessageModel } from '~/models/message';

let server: MongoMemoryServer;
const Message = mongoose.models.Message ?? createMessageModel(mongoose);
const methods = createContextMetricsMethods(mongoose);
const originalStrict = process.env.TENANT_ISOLATION_STRICT;

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri());
  await Message.init();
});
beforeEach(() => {
  process.env.TENANT_ISOLATION_STRICT = 'false';
  resetTenantStrictCache();
});
afterEach(async () => {
  await runAsSystem(async () => {
    await Message.deleteMany({});
  });
  if (originalStrict === undefined) delete process.env.TENANT_ISOLATION_STRICT;
  else process.env.TENANT_ISOLATION_STRICT = originalStrict;
  resetTenantStrictCache();
});
afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

async function record(tenantId: string, conversationId: string, messageId: string) {
  await tenantStorage.run({ tenantId }, () =>
    Message.create({
      conversationId,
      messageId,
      user: new mongoose.Types.ObjectId().toString(),
      sender: 'assistant',
      text: 'Private conversation fixture: must never appear in diagnostics',
      isCreatedByUser: false,
      metadata: {
        contextUsage: {
          contextBudget: 128000,
          breakdown: {
            systemMessageTokens: 474,
            toolSchemaTokens: 30317,
            toolTokenCounts: { leaf_save_note: 247 },
            privatePrompt: 'Must not leave storage',
          },
        },
      },
    }),
  );
}

it('isolates tenants and projects accounting without conversation content or invented counts', async () => {
  await record('tenant-a', 'conversation-a', 'message-a');
  await record('tenant-b', 'conversation-b', 'message-b');
  const rows = await tenantStorage.run({ tenantId: 'tenant-a' }, () =>
    methods.getContextSnapshots(),
  );
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    conversationId: 'conversation-a',
    systemMessageTokens: 474,
    toolSchemaTokens: 30317,
    tools: [{ name: 'leaf_save_note', tokens: 247 }],
  });
  expect(rows[0]).not.toHaveProperty('summaryTokens');
  expect(JSON.stringify(rows)).not.toContain('Private');
  expect(JSON.stringify(rows)).not.toContain('Must not');
  expect(
    await tenantStorage.run({ tenantId: 'tenant-a' }, () =>
      methods.getContextSnapshots('conversation-b'),
    ),
  ).toEqual([]);
});

it('fails without a tenant in strict mode and does not hide a storage failure', async () => {
  process.env.TENANT_ISOLATION_STRICT = 'true';
  resetTenantStrictCache();
  await expect(methods.getContextSnapshots()).rejects.toThrow(
    'without tenant context in strict mode',
  );
  const query = jest.spyOn(Message, 'aggregate').mockImplementationOnce(() => {
    throw new Error('private database failure');
  });
  await expect(
    tenantStorage.run({ tenantId: 'tenant-a' }, () => methods.getContextSnapshots()),
  ).rejects.toThrow('private database failure');
  query.mockRestore();
});

it('returns only the latest 20 snapshots in the tenant or exact conversation', async () => {
  for (let index = 0; index < 44; index++) {
    const messageId = 'message-' + index;
    await record('tenant-a', index % 2 === 0 ? 'conversation-a' : 'conversation-b', messageId);
    await tenantStorage.run({ tenantId: 'tenant-a' }, () =>
      Message.updateOne(
        { messageId },
        { createdAt: new Date(1700000000000 + index * 1000) },
        { timestamps: false },
      ),
    );
  }
  const rows = await tenantStorage.run({ tenantId: 'tenant-a' }, () =>
    methods.getContextSnapshots(),
  );
  expect(rows).toHaveLength(20);
  expect(rows.map((row) => row.messageId)).toEqual(
    Array.from({ length: 20 }, (_, index) => 'message-' + (43 - index)),
  );
  const filtered = await tenantStorage.run({ tenantId: 'tenant-a' }, () =>
    methods.getContextSnapshots('conversation-a'),
  );
  expect(filtered).toHaveLength(20);
  expect(filtered.every((row) => row.conversationId === 'conversation-a')).toBe(true);
  expect(filtered.map((row) => row.messageId)).toEqual(
    Array.from({ length: 20 }, (_, index) => 'message-' + (42 - index * 2)),
  );
});

it('refuses the system tenant as a diagnostics scope', async () => {
  await expect(runAsSystem(() => methods.getContextSnapshots())).rejects.toThrow(
    'TENANT_SCOPE_REQUIRED',
  );
});

it('reads only absent-tenant legacy rows in non-strict single-tenant mode', async () => {
  await record('tenant-a', 'scoped-a', 'scoped-a-message');
  await record('tenant-b', 'scoped-b', 'scoped-b-message');
  await Message.create({
    conversationId: 'legacy',
    messageId: 'legacy-message',
    user: new mongoose.Types.ObjectId().toString(),
    sender: 'assistant',
    isCreatedByUser: false,
    metadata: {
      contextUsage: { breakdown: { toolTokenCounts: { exact_zero: 0 } } },
    },
  });
  const rows = await methods.getContextSnapshots();
  expect(rows.map((row) => row.messageId)).toEqual(['legacy-message']);
  expect(rows[0].tools).toEqual([{ name: 'exact_zero', tokens: 0 }]);
  expect(await methods.getContextSnapshots('scoped-a')).toEqual([]);
  expect(
    await tenantStorage.run({ tenantId: 'tenant-a' }, () => methods.getContextSnapshots('legacy')),
  ).toEqual([]);
});

it.each([
  null,
  [],
  'invalid-map',
  { tool: null },
  { tool: -1 },
  { tool: 0.5 },
  { tool: '1' },
  { tool: false },
  { tool: Number.NaN },
  { tool: Number.POSITIVE_INFINITY },
  { tool: Number.MAX_SAFE_INTEGER + 1 },
  { '': 1 },
  { '   ': 1 },
])(
  'rejects corrupt persisted tool accounting instead of filtering/defaulting: %p',
  async (counts) => {
    await record('tenant-a', 'corrupt', 'corrupt-message');
    await runAsSystem(() =>
      Message.updateOne(
        { messageId: 'corrupt-message' },
        { $set: { 'metadata.contextUsage.breakdown.toolTokenCounts': counts } },
      ),
    );
    await expect(
      tenantStorage.run({ tenantId: 'tenant-a' }, () => methods.getContextSnapshots('corrupt')),
    ).rejects.toThrow('CONTEXT_METRICS_INVALID_TOOL_COUNTS');
  },
);

it('allows absent tool measurements without manufacturing any tool count', async () => {
  await record('tenant-a', 'absent', 'absent-message');
  await runAsSystem(() =>
    Message.updateOne(
      { messageId: 'absent-message' },
      { $unset: { 'metadata.contextUsage.breakdown.toolTokenCounts': 1 } },
    ),
  );
  const rows = await tenantStorage.run({ tenantId: 'tenant-a' }, () =>
    methods.getContextSnapshots(),
  );
  expect(rows[0].tools).toEqual([]);
  expect(rows[0]).not.toHaveProperty('toolCount');
});

it('does not broaden single-tenant reads to null or empty named fields', async () => {
  for (const [index, tenantId] of [null, ''].entries()) {
    await runAsSystem(async () =>
      Message.collection.insertOne({
        tenantId,
        conversationId: `ambiguous-${index}`,
        messageId: `ambiguous-${index}`,
        user: new mongoose.Types.ObjectId().toString(),
        sender: 'assistant',
        isCreatedByUser: false,
        createdAt: new Date(),
        metadata: { contextUsage: { breakdown: { toolTokenCounts: { tool: 1 } } } },
      }),
    );
  }
  expect(await methods.getContextSnapshots()).toEqual([]);
});

it('keeps a valid tenant scoped even when strict mode is enabled', async () => {
  await record('tenant-a', 'strict-a', 'strict-a-message');
  await record('tenant-b', 'strict-b', 'strict-b-message');
  process.env.TENANT_ISOLATION_STRICT = 'true';
  resetTenantStrictCache();
  const rows = await tenantStorage.run({ tenantId: 'tenant-a' }, async () =>
    methods.getContextSnapshots(),
  );
  expect(rows.map((row) => row.messageId)).toEqual(['strict-a-message']);
});

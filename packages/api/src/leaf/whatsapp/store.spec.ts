import { Pool } from 'pg';
import type { WhatsAppSettings } from 'librechat-data-provider';
import type { WhatsAppBinding, WhatsAppSourceBatch } from './types';
import { FoundationError } from '../foundation/types';
import { WhatsAppStore } from './store';

describe('WhatsAppStore rejects invalid input before persistence', () => {
  const pool = new Pool({ host: '127.0.0.1', port: 1, connectionTimeoutMillis: 100 });
  const store = new WhatsAppStore(pool);
  const binding: WhatsAppBinding = {
    tenantId: 'validation-test',
    riverUserId: 'user',
    accountId: 'account',
    label: 'Personal',
    storePath: '/validation/source',
    timeZone: 'Asia/Singapore',
  };
  const settings: WhatsAppSettings = {
    mode: 'draft',
    dailySummaryEnabled: false,
    voiceTranscriptionEnabled: false,
    summaryTime: '22:00',
    timeZone: binding.timeZone,
  };
  afterAll(async () => pool.end());

  test('bootstrap migrates legacy account-wide summary opt-in to off', async () => {
    const statements: string[] = [];
    const client = {
      query: async (statement: string) => {
        statements.push(statement);
        return { rows: [] };
      },
      release: () => undefined,
    };
    const mockPool = { connect: async () => client } as unknown as Pool;
    await new WhatsAppStore(mockPool).bootstrap();
    const bootstrapSql = statements.find((statement) =>
      statement.includes('ALTER TABLE leaf_whatsapp.accounts'),
    );
    expect(bootstrapSql).toContain(
      "jsonb_set(settings, '{dailySummaryEnabled}', 'false'::jsonb, true)",
    );
    expect(bootstrapSql).toContain(
      "settings->'dailySummaryEnabled' IS DISTINCT FROM 'false'::jsonb",
    );
  });

  test.each(['tenantId', 'riverUserId', 'accountId', 'label', 'storePath', 'timeZone'])(
    'rejects missing/null/empty binding field %s',
    async (field) => {
      for (const value of [undefined, null, '', '   ']) {
        const input: WhatsAppBinding = JSON.parse(JSON.stringify({ ...binding, [field]: value }));
        await expect(store.ensureAccount(input)).rejects.toThrow('WHATSAPP_INVALID_BINDING');
      }
    },
  );
  test('rejects invalid time zone and source session keys', async () => {
    await expect(store.ensureAccount({ ...binding, timeZone: 'invalid/zone' })).rejects.toThrow(
      'WHATSAPP_INVALID_BINDING',
    );
    const input: WhatsAppBinding = JSON.parse(
      JSON.stringify({ ...binding, sessionKey: 'must-not-store' }),
    );
    await expect(store.ensureAccount(input)).rejects.toThrow('WHATSAPP_INVALID_BINDING');
  });
  test.each(['privateLine', 'companyLine'] as const)(
    'registers a resolved binding marked %s after pairing',
    async (kind) => {
      const query = jest.fn(async (statement: string) => ({
        rows: statement.includes('SELECT label, source_account_ref')
          ? [{ label: binding.label, source_account_ref: binding.storePath }]
          : [],
      }));
      const resolvedStore = new WhatsAppStore({
        connect: async () => ({ query, release: jest.fn() }),
      } as unknown as Pool);
      await expect(
        resolvedStore.ensureAccount({ ...binding, [kind]: true }, 'off'),
      ).resolves.toBeUndefined();
      expect(query).toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO leaf_whatsapp.accounts'),
        expect.any(Array),
      );
    },
  );
  test('rejects a binding classified as both private and company', async () => {
    await expect(
      store.ensureAccount({ ...binding, privateLine: true, companyLine: true }),
    ).rejects.toThrow('WHATSAPP_INVALID_BINDING');
  });
  test('rejects invalid owner and account identifiers', async () => {
    await expect(store.accounts({ ...binding, tenantId: '' })).rejects.toThrow(
      'WHATSAPP_INVALID_OWNER',
    );
    await expect(store.account(binding, '')).rejects.toThrow('WHATSAPP_INVALID_ACCOUNT_ID');
    await expect(store.messages(binding, binding.accountId, '')).rejects.toThrow(
      'WHATSAPP_INVALID_CHAT_ID',
    );
  });
  test('rejects a relative canonical source before any database connection', async () => {
    await expect(
      store.claimSource(binding, binding.accountId, 'relative/wacli.db'),
    ).rejects.toMatchObject({ code: 'WHATSAPP_SOURCE_PATH_INVALID' });
  });
  test('authorizes captured chat rows without requiring a message row', async () => {
    const query = jest.fn(async (statement: string, values: unknown[]) => {
      expect(statement).toContain('c.tenant_id=$1 AND c.river_user_id=$2 AND c.account_id=$3');
      expect(statement).toContain('c.chat_id=ANY($4::text[])');
      expect(statement).not.toContain('leaf_whatsapp.messages');
      expect(values).toEqual([
        binding.tenantId,
        binding.riverUserId,
        binding.accountId,
        ['123@bot'],
      ]);
      return { rows: [{ chat_id: '123@bot' }] };
    });
    const scopedStore = new WhatsAppStore({ query } as unknown as Pool);
    await expect(
      scopedStore.assertCapturedChats(binding, binding.accountId, ['123@bot']),
    ).resolves.toBeUndefined();
    expect(query).toHaveBeenCalledTimes(1);
  });
  test.each([
    { tenantId: 'other-tenant', riverUserId: binding.riverUserId, accountId: binding.accountId },
    { tenantId: binding.tenantId, riverUserId: binding.riverUserId, accountId: 'other-account' },
  ])('rejects a chat not returned within the requested tenant/account scope', async (owner) => {
    const query = jest.fn(async () => ({ rows: [] }));
    const scopedStore = new WhatsAppStore({ query } as unknown as Pool);
    await expect(
      scopedStore.assertCapturedChats(owner, owner.accountId, ['123@bot']),
    ).rejects.toMatchObject({ code: 'WHATSAPP_CHAT_NOT_FOUND' });
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('c.tenant_id=$1 AND c.river_user_id=$2 AND c.account_id=$3'),
      [owner.tenantId, owner.riverUserId, owner.accountId, ['123@bot']],
    );
  });
  test('preserves the shared HTTP domain error type and safe code', async () => {
    await expect(store.account(binding, '')).rejects.toBeInstanceOf(FoundationError);
    await expect(store.account(binding, '')).rejects.toMatchObject({
      code: 'WHATSAPP_INVALID_ACCOUNT_ID',
    });
    await expect(
      store.settings(binding, binding.accountId, { ...settings, mode: 'auto' }, 1),
    ).rejects.toBeInstanceOf(FoundationError);
    await expect(store.chats(binding, binding.accountId, 'invalid')).rejects.toBeInstanceOf(
      FoundationError,
    );
  });
  test('rejects unimplemented settings, missing fields, and revisions', async () => {
    await expect(
      store.settings(binding, binding.accountId, { ...settings, mode: 'auto' }, 1),
    ).rejects.toThrow('WHATSAPP_SETTINGS_INVALID');
    await expect(
      store.settings(binding, binding.accountId, { ...settings, dailySummaryEnabled: true }, 1),
    ).rejects.toThrow('WHATSAPP_SETTINGS_INVALID');
    for (const field of Object.keys(settings)) {
      const input: WhatsAppSettings = JSON.parse(
        JSON.stringify({ ...settings, [field]: undefined }),
      );
      await expect(store.settings(binding, binding.accountId, input, 1)).rejects.toThrow(
        'WHATSAPP_SETTINGS_INVALID',
      );
    }
    for (const revision of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      await expect(store.settings(binding, binding.accountId, settings, revision)).rejects.toThrow(
        'WHATSAPP_INVALID_REVISION',
      );
    }
  });
  test.each(['id', 'chatId', 'timestamp', 'fromMe'])(
    'rejects invalid required source field %s',
    async (field) => {
      for (const value of [undefined, null, '', '   ']) {
        const batch: WhatsAppSourceBatch = JSON.parse(
          JSON.stringify({
            sourceCursor: 0,
            removals: [],
            messages: [
              {
                id: 'message',
                chatId: '12025550123@s.whatsapp.net',
                timestamp: '2026-10-06T00:00:00Z',
                fromMe: false,
                [field]: value,
              },
            ],
          }),
        );
        await expect(store.capture(binding, binding.accountId, batch)).rejects.toThrow(
          'WHATSAPP_INVALID_SOURCE_BATCH',
        );
      }
    },
  );
  test('rejects invalid source cursors, dates, duplicate keys, and private fields', async () => {
    const message = {
      id: 'message',
      chatId: '12025550123@s.whatsapp.net',
      timestamp: '2026-10-06T00:00:00Z',
      fromMe: false,
    };
    const invalid: WhatsAppSourceBatch[] = [
      { messages: [], removals: [], sourceCursor: -1 },
      { messages: [], removals: [], sourceCursor: Number.MAX_SAFE_INTEGER + 1 },
      {
        messages: [{ ...message, timestamp: '2026-02-30T00:00:00Z' }],
        removals: [],
        sourceCursor: 0,
      },
      { messages: [message, message], removals: [], sourceCursor: 0 },
      { messages: [], removals: [{ chatId: '', messageId: 'm' }], sourceCursor: 0 },
      JSON.parse(
        JSON.stringify({
          messages: [{ ...message, storePath: '/secret' }],
          removals: [],
          sourceCursor: 0,
        }),
      ),
      JSON.parse(
        JSON.stringify({ messages: [], removals: [], sourceCursor: 0, sessionKey: 'secret' }),
      ),
    ];
    for (const batch of invalid) {
      await expect(store.capture(binding, binding.accountId, batch)).rejects.toThrow(
        'WHATSAPP_INVALID_SOURCE_BATCH',
      );
    }
  });
  test.each(['', '!', 'e30', 'e30=', 'a'.repeat(8193)])(
    'rejects malformed page cursor',
    async (cursor) => {
      await expect(store.chats(binding, binding.accountId, cursor)).rejects.toThrow(
        'WHATSAPP_CURSOR_INVALID',
      );
      await expect(store.messages(binding, binding.accountId, 'chat', cursor)).rejects.toThrow(
        'WHATSAPP_CURSOR_INVALID',
      );
    },
  );
});

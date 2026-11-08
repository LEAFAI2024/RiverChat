import { Pool } from 'pg';
import {
  saveWhatsAppCalls,
  saveWhatsAppCallAvailability,
  readWhatsAppCallAvailability,
  WHATSAPP_PERSONAL_CALL_STATUS_SCHEMA,
  WHATSAPP_COMPANY_CALL_STATUS_SCHEMA,
  readWhatsAppTimelineRows,
  WHATSAPP_COMPANY_CALL_INDEX,
  WHATSAPP_COMPANY_CALL_SCHEMA,
  WHATSAPP_PERSONAL_CALL_INDEX,
  WHATSAPP_PERSONAL_CALL_SCHEMA,
} from '../../../../data-schemas/src/methods/whatsappCalls';
import { WhatsAppCompanyLineDataStore } from '../whatsapp-company-lines/line-data';
import { readWhatsAppTimeline } from './timeline';

const integration = process.env.LEAF_WHATSAPP_PG_TEST === '1' ? describe : describe.skip;

integration('WhatsApp call storage in isolated PostgreSQL', () => {
  const pool = new Pool({
    host: '127.0.0.1',
    port: 55439,
    database: 'leaf_foundation_test',
    user: 'leaf_test',
    password: 'isolated_local_test_only',
  });
  const personal = {
    kind: 'personal' as const,
    tenantId: 'tenant',
    userId: 'user',
    accountId: 'account',
  };
  const company = {
    kind: 'company' as const,
    tenantId: 'tenant',
    lineId: '00000000-0000-4000-8000-000000000001',
    generation: 1,
    providerAccountReference: 'provider-account',
  };
  const call = { chatId: 'chat', callId: 'call', timestamp: 100, eventType: 'offer' };

  beforeAll(async () => {
    const identity = await pool.query<{ database: string; role: string }>(
      'SELECT current_database() AS database, current_user AS role',
    );
    if (
      identity.rows[0]?.database !== 'leaf_foundation_test' ||
      identity.rows[0]?.role !== 'leaf_test'
    )
      throw new Error('WHATSAPP_TEST_REQUIRES_ISOLATED_DATABASE');
    await pool.query(`CREATE SCHEMA leaf_whatsapp; CREATE SCHEMA leaf_whatsapp_company; CREATE SCHEMA leaf_foundation;
      CREATE TABLE leaf_whatsapp.accounts (tenant_id text,river_user_id text,account_id text,
        PRIMARY KEY (tenant_id,river_user_id,account_id));
      CREATE TABLE leaf_whatsapp.chats (tenant_id text,river_user_id text,account_id text,chat_id text,
        PRIMARY KEY (tenant_id,river_user_id,account_id,chat_id));
      CREATE TABLE leaf_whatsapp.messages (tenant_id text,river_user_id text,account_id text,chat_id text,
        message_id text COLLATE "C",source_timestamp timestamptz,payload jsonb,removed boolean);
      CREATE TABLE leaf_whatsapp_company.identity_generations
        (tenant_id text,line_id uuid,generation integer,lifecycle text,provider_account_reference text,
          PRIMARY KEY (tenant_id,line_id,generation));
      CREATE TABLE leaf_whatsapp_company.chats (tenant_id text,line_id uuid,identity_generation integer,
        chat_id text,title text,is_group boolean,PRIMARY KEY (tenant_id,line_id,identity_generation,chat_id));
      CREATE TABLE leaf_whatsapp_company.messages (tenant_id text,line_id uuid,identity_generation integer,
        chat_id text,message_id text COLLATE "C",source_timestamp timestamptz,payload jsonb,removed boolean);
      CREATE TABLE leaf_whatsapp_company.lines (tenant_id text,line_id uuid,number_type text);
      CREATE TABLE leaf_whatsapp_company.number_user_assignments (tenant_id text,line_id uuid,user_id text);
      CREATE TABLE leaf_whatsapp_company.offboarded_platform_users (tenant_id text,platform_user_id text);
      CREATE TABLE leaf_whatsapp_company.project_lines (tenant_id text,line_id uuid,group_id text,enabled boolean);
      CREATE TABLE leaf_foundation.memberships (tenant_id text,group_id text,river_user_id text,revoked_at timestamptz);
      ${WHATSAPP_PERSONAL_CALL_SCHEMA}; ${WHATSAPP_COMPANY_CALL_SCHEMA};
      ${WHATSAPP_PERSONAL_CALL_STATUS_SCHEMA}; ${WHATSAPP_COMPANY_CALL_STATUS_SCHEMA};
      ${WHATSAPP_PERSONAL_CALL_INDEX}; ${WHATSAPP_COMPANY_CALL_INDEX};
      INSERT INTO leaf_whatsapp.accounts VALUES ('tenant','user','account'),('tenant','other','other');
      INSERT INTO leaf_whatsapp_company.lines VALUES ('tenant','00000000-0000-4000-8000-000000000001','private');
      INSERT INTO leaf_whatsapp_company.number_user_assignments VALUES ('tenant','00000000-0000-4000-8000-000000000001','user');
      INSERT INTO leaf_whatsapp_company.identity_generations VALUES
        ('tenant','00000000-0000-4000-8000-000000000001',1,'active','provider-account'),
        ('tenant','00000000-0000-4000-8000-000000000001',2,'active','provider-account'),
        ('tenant','00000000-0000-4000-8000-000000000001',3,'retired','provider-account')`);
  });

  test('keeps call availability scoped and recovers after a successful scan', async () => {
    const client = await pool.connect();
    const companyRead = { ...company, userId: 'user', adminRead: false };
    try {
      expect(await readWhatsAppCallAvailability(client, personal)).toBeNull();
      await saveWhatsAppCallAvailability(client, personal, false);
      await saveWhatsAppCallAvailability(client, company, false);
      expect(await readWhatsAppCallAvailability(client, personal)).toBe(false);
      expect(await readWhatsAppCallAvailability(client, companyRead)).toBe(false);
      expect(
        await readWhatsAppCallAvailability(client, { ...companyRead, userId: 'other' }),
      ).toBeNull();
      expect(
        await readWhatsAppCallAvailability(client, { ...companyRead, generation: 2 }),
      ).toBeNull();
      await expect(
        saveWhatsAppCallAvailability(
          client,
          { ...company, providerAccountReference: 'other' },
          true,
        ),
      ).rejects.toThrow('WHATSAPP_CALL_SCOPE_INVALID');
      await saveWhatsAppCallAvailability(client, personal, true);
      expect(await readWhatsAppCallAvailability(client, personal)).toBe(true);
      expect((await readWhatsAppTimeline(pool, personal, 'chat')).callHistoryAvailable).toBe(true);
    } finally {
      client.release();
    }
  });

  test('reads calls and availability from the same snapshot during a concurrent scan', async () => {
    const connection = await pool.connect();
    try {
      await saveWhatsAppCallAvailability(connection, personal, false);
    } finally {
      connection.release();
    }
    const wrappedPool = {
      connect: async () => {
        const client = await pool.connect();
        return {
          release: (discard?: boolean) => client.release(discard),
          query: async (sql: string, values?: unknown[]) => {
            const result = await client.query(sql, values);
            if (sql.startsWith('SELECT kind,id,payload')) {
              const writer = await pool.connect();
              try {
                await writer.query('BEGIN');
                await saveWhatsAppCalls(writer, personal, [{ ...call, chatId: 'snapshot' }]);
                await saveWhatsAppCallAvailability(writer, personal, true);
                await writer.query('COMMIT');
              } finally {
                writer.release();
              }
            }
            return result;
          },
        };
      },
    } as unknown as Pool;
    const before = await readWhatsAppTimeline(wrappedPool, personal, 'snapshot');
    expect(before.items).toEqual([]);
    expect(before.callHistoryAvailable).toBe(false);
    const after = await readWhatsAppTimeline(pool, personal, 'snapshot');
    expect(after.items).toHaveLength(1);
    expect(after.callHistoryAvailable).toBe(true);
  });
  afterAll(async () => {
    await pool.end();
  });

  test('updates a call without mixing accounts or company generations', async () => {
    const client = await pool.connect();
    try {
      await saveWhatsAppCalls(client, personal, [call]);
      await saveWhatsAppCalls(client, { ...personal, userId: 'other', accountId: 'other' }, [call]);
      await saveWhatsAppCalls(client, company, [call]);
      await saveWhatsAppCalls(client, { ...company, generation: 2 }, [call]);
      await saveWhatsAppCalls(client, personal, [
        { ...call, eventType: 'call_log', outcome: 'missed', timestamp: 101 },
      ]);
      const privateRows = await client.query<{ river_user_id: string; outcome: string | null }>(
        "SELECT river_user_id,payload->>'outcome' AS outcome FROM leaf_whatsapp.calls WHERE chat_id='chat' ORDER BY river_user_id",
      );
      expect(privateRows.rows).toEqual([
        { river_user_id: 'other', outcome: null },
        { river_user_id: 'user', outcome: 'missed' },
      ]);
      const companyRows = await client.query<{ identity_generation: number }>(
        'SELECT identity_generation FROM leaf_whatsapp_company.calls ORDER BY identity_generation',
      );
      expect(companyRows.rows.map((row) => row.identity_generation)).toEqual([1, 2]);
      await expect(
        saveWhatsAppCalls(client, { ...company, generation: 3 }, [call]),
      ).rejects.toThrow('WHATSAPP_CALL_SCOPE_INVALID');
      await expect(
        saveWhatsAppCalls(client, { ...company, providerAccountReference: 'other' }, [call]),
      ).rejects.toThrow('WHATSAPP_CALL_SCOPE_INVALID');
    } finally {
      client.release();
    }
  });

  test('rejects invalid records and oversized batches', async () => {
    const client = await pool.connect();
    try {
      await expect(saveWhatsAppCalls(client, personal, [{ ...call, callId: '' }])).rejects.toThrow(
        'WHATSAPP_CALL_RECORD_INVALID',
      );
      await expect(
        saveWhatsAppCalls(
          client,
          personal,
          Array.from({ length: 251 }, () => call),
        ),
      ).rejects.toThrow('WHATSAPP_CALL_RECORD_INVALID');
      await expect(saveWhatsAppCalls(client, personal, [call, call])).rejects.toThrow(
        'WHATSAPP_CALL_RECORD_INVALID',
      );
    } finally {
      client.release();
    }
  });

  test('rolls back previously written batches when capture fails', async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await saveWhatsAppCalls(client, personal, [{ ...call, callId: 'rollback-1' }]);
      await saveWhatsAppCalls(client, personal, [{ ...call, callId: 'rollback-2' }]);
      await client.query('ROLLBACK');
      const result = await client.query<{ count: string }>(
        "SELECT count(*) AS count FROM leaf_whatsapp.calls WHERE call_id LIKE 'rollback-%'",
      );
      expect(result.rows[0].count).toBe('0');
    } finally {
      client.release();
    }
  });

  test('paginates mixed same-time records without leaking other accounts', async () => {
    const client = await pool.connect();
    try {
      await client.query(`INSERT INTO leaf_whatsapp.messages
        SELECT 'tenant','user','account','timeline','id-' || n,to_timestamp(200),
          jsonb_build_object('id','id-' || n,'chatId','timeline','timestamp','1970-01-01T00:03:20Z','fromMe',false),false
        FROM generate_series(1,51) n`);
      await saveWhatsAppCalls(client, personal, [
        { ...call, chatId: 'timeline', callId: 'id-1', timestamp: 200 },
      ]);
      await saveWhatsAppCalls(client, { ...personal, userId: 'other', accountId: 'other' }, [
        { ...call, chatId: 'timeline', callId: 'hidden', timestamp: 201 },
      ]);
      const scope = { ...personal };
      const first = await readWhatsAppTimelineRows(client, scope, 'timeline');
      expect(first).toHaveLength(51);
      const last = first[49];
      const second = await readWhatsAppTimelineRows(client, scope, 'timeline', {
        at: last.at,
        kind: last.kind,
        id: last.id,
      });
      const combined = [...first.slice(0, 50), ...second];
      expect(combined).toHaveLength(52);
      expect(new Set(combined.map((row) => `${row.kind}:${row.id}`)).size).toBe(52);
      expect(combined.some((row) => row.id === 'hidden')).toBe(false);
      expect(
        combined
          .filter((row) => row.id === 'id-1')
          .map((row) => row.kind)
          .sort(),
      ).toEqual(['call', 'message']);
      const page1 = await readWhatsAppTimeline(pool, scope, 'timeline');
      expect(page1.items).toHaveLength(50);
      expect(page1.nextCursor).not.toBeNull();
      const page2 = await readWhatsAppTimeline(pool, scope, 'timeline', page1.nextCursor!);
      expect(page2.items).toHaveLength(2);
      await expect(
        readWhatsAppTimeline(
          pool,
          { ...scope, userId: 'other', accountId: 'other' },
          'timeline',
          page1.nextCursor!,
        ),
      ).rejects.toMatchObject({ code: 'WHATSAPP_CURSOR_INVALID' });
    } finally {
      client.release();
    }
  });

  test('enforces company assignment and current identity when reading calls', async () => {
    const client = await pool.connect();
    try {
      const scope = {
        kind: 'company' as const,
        tenantId: company.tenantId,
        lineId: company.lineId,
        generation: 1,
        userId: 'user',
        adminRead: false,
      };
      await saveWhatsAppCalls(client, company, [call]);
      expect(
        (await readWhatsAppTimelineRows(client, scope, 'chat')).some((row) => row.kind === 'call'),
      ).toBe(true);
      expect(await readWhatsAppTimelineRows(client, { ...scope, userId: 'other' }, 'chat')).toEqual(
        [],
      );
      await client.query(
        "UPDATE leaf_whatsapp_company.identity_generations SET lifecycle='retired' WHERE generation=1",
      );
      expect(await readWhatsAppTimelineRows(client, scope, 'chat')).toEqual([]);
    } finally {
      client.release();
    }
  });

  test('lists and opens a company chat with only a call', async () => {
    const client = await pool.connect();
    const chatId = '12025559999@s.whatsapp.net';
    try {
      await client.query('BEGIN');
      await saveWhatsAppCalls(client, { ...company, generation: 2 }, [
        { chatId, callId: 'first', timestamp: 1791251000, eventType: 'offer' },
      ]);
      await saveWhatsAppCalls(client, { ...company, generation: 2 }, [
        {
          chatId,
          chatName: 'Call only',
          callId: 'only',
          timestamp: 1791252000,
          eventType: 'call_log',
          outcome: 'missed',
        },
      ]);
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    const data = new WhatsAppCompanyLineDataStore(pool);
    const scope = {
      tenantId: company.tenantId,
      lineId: company.lineId,
      identityGeneration: 2,
      providerAccountReference: company.providerAccountReference,
    };
    const access = { platformUserId: 'user' };
    const page = await data.listChats(scope, access);
    expect(page.items).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: chatId, title: 'Call only' })]),
    );
    await expect(data.readChat(scope, access, chatId)).resolves.toMatchObject({
      id: chatId,
      title: 'Call only',
    });
  });
});

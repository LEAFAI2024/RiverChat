import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { bootstrapWhatsAppCompanyLineSchema } from './postgres';
import { WhatsAppCompanyLineDataStore } from './line-data';

const integration = process.env.LEAF_WHATSAPP_PG_TEST === '1' ? describe : describe.skip;

integration('company WhatsApp revoked message replay', () => {
  const pool = new Pool({
    host: '127.0.0.1',
    port: 55439,
    database: 'leaf_foundation_test',
    user: 'leaf_test',
    password: 'isolated_local_test_only',
    max: 2,
    connectionTimeoutMillis: 3000,
  });

  beforeAll(async () => {
    const probe = await pool.query<{ database: string; role: string }>(
      'SELECT current_database() AS database,current_user AS role',
    );
    if (probe.rows[0]?.database !== 'leaf_foundation_test' || probe.rows[0]?.role !== 'leaf_test')
      throw new Error('ONLY_OWNED_ISOLATED_DATABASE_ALLOWED');
    await bootstrapWhatsAppCompanyLineSchema(pool);
  });

  afterAll(async () => pool.end());

  test('a replayed removed message cannot recreate its company contact', async () => {
    const tenantId = `replay-${randomUUID()}`;
    const lineId = randomUUID();
    const accountId = randomUUID();
    const scope = { tenantId, lineId, identityGeneration: 1, providerAccountReference: accountId };
    const chatId = '123456789@lid';
    const message = {
      id: 'synthetic-message',
      chatId,
      chatTitle: 'Synthetic contact',
      timestamp: '2026-11-08T01:00:00Z',
      fromMe: false,
      text: 'synthetic',
    };
    const lockKey = JSON.stringify([tenantId, lineId, 1]);
    const data = new WhatsAppCompanyLineDataStore(pool);
    const client = await pool.connect();
    try {
      await client.query(
        `INSERT INTO leaf_whatsapp_company.lines (tenant_id,line_id,created_by_user_id,number_type)
         VALUES ($1,$2,'test','company')`,
        [tenantId, lineId],
      );
      await client.query(
        `INSERT INTO leaf_whatsapp_company.identity_generations
         (tenant_id,line_id,generation,lifecycle,e164_phone_number,provider_account_reference,
          evidence_source_kind,evidence_source_reference,identity_observed_at,verified_at,
          verified_by_user_id,verification_reference)
         VALUES ($1,$2,1,'active','+12025550001',$3,'isolated-provider-observation',
           'synthetic:test',now(),now(),'test','synthetic:test')`,
        [tenantId, lineId, accountId],
      );
      await client.query('SELECT pg_advisory_lock(hashtextextended($1,0))', [lockKey]);
      for (const batch of [
        { messages: [message], removals: [], sourceCursor: 1 },
        { messages: [], removals: [{ chatId, messageId: message.id }], sourceCursor: 0 },
        { messages: [message], removals: [], sourceCursor: 2 },
      ]) {
        const scan = randomUUID();
        await data.beginSourceScan(scope, scan, undefined, client);
        await data.capture(scope, batch, scan, undefined, client);
        if (batch.sourceCursor === 1) {
          const initial = await client.query(
            'SELECT chat_id,observed_name FROM leaf_whatsapp_company.contacts WHERE tenant_id=$1 AND line_id=$2',
            [tenantId, lineId],
          );
          expect(initial.rows).toEqual([{ chat_id: chatId, observed_name: 'Synthetic contact' }]);
        }
      }
      const stored = await client.query(
        `SELECT removed,payload FROM leaf_whatsapp_company.messages
         WHERE tenant_id=$1 AND line_id=$2 AND chat_id=$3 AND message_id=$4`,
        [tenantId, lineId, chatId, message.id],
      );
      expect(stored.rows).toEqual([{ removed: true, payload: null }]);
      const contacts = await client.query(
        'SELECT chat_id FROM leaf_whatsapp_company.contacts WHERE tenant_id=$1 AND line_id=$2',
        [tenantId, lineId],
      );
      expect(contacts.rows).toEqual([]);
    } finally {
      await client.query('SELECT pg_advisory_unlock(hashtextextended($1,0))', [lockKey]);
      for (const table of [
        'analysis_work_items',
        'contacts',
        'messages',
        'chats',
        'source_state',
        'source_scan_state',
        'identity_generations',
        'lines',
      ])
        await client.query(
          `DELETE FROM leaf_whatsapp_company.${table} WHERE tenant_id=$1 AND line_id=$2`,
          [tenantId, lineId],
        );
      client.release();
    }
  });
});

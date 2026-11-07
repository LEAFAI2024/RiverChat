import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { WHATSAPP_COMPANY_ACCESS_SCHEMA } from '@librechat/data-schemas';
import { bootstrapWhatsAppCompanyLineSchema } from './postgres';
import { WhatsAppCompanyLineDataStore } from './line-data';
import { bootstrapSQL } from '../foundation/migration';
import { WhatsAppCompanyLineStore } from './store';

const integration = process.env.LEAF_WHATSAPP_PG_TEST === '1' ? describe : describe.skip;

integration('WhatsApp company-line PostgreSQL tenant isolation', () => {
  const pool = new Pool({
    host: '127.0.0.1',
    port: 55439,
    database: 'leaf_foundation_test',
    user: 'leaf_test',
    password: 'isolated_local_test_only',
    max: 4,
    connectionTimeoutMillis: 3000,
  });
  const lineId = randomUUID();
  const otherLineId = randomUUID();
  const profileId = randomUUID();
  const otherProfileId = randomUUID();
  const accountId = randomUUID();
  const otherAccountId = randomUUID();
  const tenantA = `company-line-isolation-a-${randomUUID()}`;
  const tenantB = `company-line-isolation-b-${randomUUID()}`;
  const userA = `company-line-isolation-user-a-${randomUUID()}`;
  const userB = `company-line-isolation-user-b-${randomUUID()}`;
  const userC = `company-line-isolation-user-c-${randomUUID()}`;
  const chatId = '12025550123-987654321@g.us';
  const sourceMessageId = 'tenant-shared-source-message';
  const lines = new WhatsAppCompanyLineStore(pool);
  const data = new WhatsAppCompanyLineDataStore(pool);
  const timestamp = '2026-10-14T04:00:00.000Z';
  let schemaReady = false;

  async function removeTenantData(
    tenantId: string,
    targetLineId: string,
    targetProfileId: string,
  ): Promise<void> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const table of [
        'contacts',
        'messages',
        'chat_preferences',
        'chats',
        'source_state',
        'source_scan_state',
        'analysis_work_items',
        'analysis_checkpoints',
      ]) {
        await client.query(
          `DELETE FROM leaf_whatsapp_company.${table} WHERE tenant_id=$1 AND line_id=$2`,
          [tenantId, targetLineId],
        );
      }
      await client.query(
        'DELETE FROM leaf_whatsapp_company.staff_profile_events WHERE tenant_id=$1',
        [tenantId],
      );
      await client.query(
        'DELETE FROM leaf_whatsapp_company.line_assignment_events WHERE tenant_id=$1 AND line_id=$2',
        [tenantId, targetLineId],
      );
      await client.query(
        'DELETE FROM leaf_whatsapp_company.number_user_assignment_events WHERE tenant_id=$1 AND line_id=$2',
        [tenantId, targetLineId],
      );
      await client.query(
        'DELETE FROM leaf_whatsapp_company.number_user_assignments WHERE tenant_id=$1 AND line_id=$2',
        [tenantId, targetLineId],
      );
      await client.query(
        'DELETE FROM leaf_whatsapp_company.project_lines WHERE tenant_id=$1 AND line_id=$2',
        [tenantId, targetLineId],
      );
      await client.query(
        'DELETE FROM leaf_whatsapp_company.staff_profiles WHERE tenant_id=$1 AND staff_profile_id=$2',
        [tenantId, targetProfileId],
      );
      await client.query(
        'DELETE FROM leaf_whatsapp_company.identity_generation_events WHERE tenant_id=$1 AND line_id=$2',
        [tenantId, targetLineId],
      );
      await client.query(
        'DELETE FROM leaf_whatsapp_company.identity_generations WHERE tenant_id=$1 AND line_id=$2',
        [tenantId, targetLineId],
      );
      await client.query(
        'DELETE FROM leaf_whatsapp_company.lines WHERE tenant_id=$1 AND line_id=$2',
        [tenantId, targetLineId],
      );
      await client.query('DELETE FROM leaf_foundation.memberships WHERE tenant_id=$1', [tenantId]);
      await client.query('DELETE FROM leaf_foundation.projects WHERE tenant_id=$1', [tenantId]);
      await client.query('DELETE FROM leaf_foundation.identities WHERE tenant_id=$1', [tenantId]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async function seedLine(
    tenantId: string,
    targetLineId: string,
    targetProfileId: string,
    targetAccountId: string,
    phoneNumber: string,
    userId: string,
    marker: string,
  ): Promise<void> {
    const targetScope = {
      tenantId,
      lineId: targetLineId,
      identityGeneration: 1,
      providerAccountReference: targetAccountId,
    };
    const sourceScanId = randomUUID();
    const sourceLockKey = JSON.stringify([tenantId, targetLineId, 1]);
    await lines.createLine({
      tenantId,
      lineId: targetLineId,
      displayName: `Synthetic ${marker} company line`,
      createdByUserId: 'synthetic-admin',
    });
    await lines.verifyIdentity(
      { tenantId, lineId: targetLineId },
      {
        verificationStatus: 'verified',
        tenantId,
        lineId: targetLineId,
        identityGeneration: 1,
        providerAccountReference: targetAccountId,
        observedPhoneNumber: phoneNumber,
        observedAt: timestamp,
        sourceKind: 'isolated-provider-observation',
        sourceReference: `synthetic:${tenantId}`,
        verifiedAt: timestamp,
        verifiedByUserId: 'synthetic-admin',
        verificationReference: `verification:${tenantId}`,
      },
    );
    await lines.saveStaffProfile({
      tenantId,
      staffProfileId: targetProfileId,
      displayName: `Synthetic ${marker} reader`,
      platformUserId: userId,
      status: 'active',
      sourceReference: `synthetic:${tenantId}`,
      auditId: randomUUID(),
      changedByUserId: 'synthetic-admin',
      reason: 'isolated tenant-boundary test',
      occurredAt: timestamp,
    });
    await lines.assignLine({
      tenantId,
      lineId: targetLineId,
      assignedStaffProfileId: targetProfileId,
      auditId: randomUUID(),
      changedByUserId: 'synthetic-admin',
      reason: 'isolated tenant-boundary test',
      occurredAt: timestamp,
    });
    const groupId = `company-line-isolation-group-${marker}`;
    await pool.query(
      `INSERT INTO leaf_foundation.identities
        (tenant_id,river_user_id,leaf_user_id,email,name,verified_at)
       VALUES ($1,$2,$2,$3,$4,$5)
       ON CONFLICT (tenant_id,river_user_id) DO NOTHING`,
      [tenantId, userId, `${userId}@example.invalid`, `Synthetic ${marker} reader`, timestamp],
    );
    await pool.query(
      `INSERT INTO leaf_foundation.projects
        (tenant_id,group_id,source_name,source_scope,first_observed_at,last_observed_at)
       VALUES ($1,$2,$3,'membership_observation',$4,$4)
       ON CONFLICT (tenant_id,group_id) DO NOTHING`,
      [tenantId, groupId, `Synthetic ${marker} project`, timestamp],
    );
    await pool.query(
      `INSERT INTO leaf_foundation.memberships
        (tenant_id,river_user_id,group_id,name,roles,verified_at)
       VALUES ($1,$2,$3,$4,'[]',$5)`,
      [tenantId, userId, groupId, `Synthetic ${marker} project`, timestamp],
    );
    await pool.query(
      `INSERT INTO leaf_whatsapp_company.project_lines
        (tenant_id,group_id,line_id,enabled,is_default,revision)
       VALUES ($1,$2,$3,true,true,1)`,
      [tenantId, groupId, targetLineId],
    );
    await pool.query(
      `INSERT INTO leaf_whatsapp_company.number_user_assignments
        (tenant_id,line_id,user_id,revision)
       VALUES ($1,$2,$3,1)`,
      [tenantId, targetLineId, userId],
    );
    const sourceLockClient = await pool.connect();
    let sourceLockHeld = false;
    try {
      await sourceLockClient.query('SELECT pg_advisory_lock(hashtextextended($1,0))', [
        sourceLockKey,
      ]);
      sourceLockHeld = true;
      await data.beginSourceScan(targetScope, sourceScanId, undefined, sourceLockClient);
    } finally {
      try {
        if (sourceLockHeld)
          await sourceLockClient.query('SELECT pg_advisory_unlock(hashtextextended($1,0))', [
            sourceLockKey,
          ]);
      } finally {
        sourceLockClient.release();
      }
    }
    await data.capture(
      targetScope,
      {
        messages: [
          {
            id: sourceMessageId,
            chatId,
            chatTitle: `Synthetic ${marker} group`,
            senderId: '12025550124@s.whatsapp.net',
            senderName: `Synthetic ${marker} sender`,
            timestamp,
            fromMe: false,
            text: `Tenant marker ${marker}`,
            replyTo: { messageId: 'previous-message' },
            replyText: `Reply body ${marker}`,
          },
        ],
        removals: [],
        sourceCursor: 1,
      },
      sourceScanId,
    );
    const finishScanClient = await pool.connect();
    let finishLockHeld = false;
    try {
      await finishScanClient.query('SELECT pg_advisory_lock(hashtextextended($1,0))', [
        sourceLockKey,
      ]);
      finishLockHeld = true;
      await data.finishSourceScan(targetScope, sourceScanId, undefined, finishScanClient);
    } finally {
      try {
        if (finishLockHeld)
          await finishScanClient.query('SELECT pg_advisory_unlock(hashtextextended($1,0))', [
            sourceLockKey,
          ]);
      } finally {
        finishScanClient.release();
      }
    }
  }

  beforeAll(async () => {
    const result = await pool.query<{ database: string; role: string }>(
      'SELECT current_database() AS database,current_user AS role',
    );
    if (
      result.rows[0]?.database !== 'leaf_foundation_test' ||
      result.rows[0]?.role !== 'leaf_test'
    ) {
      throw new Error('ONLY_OWNED_ISOLATED_DATABASE_ALLOWED');
    }
    await pool.query(bootstrapSQL);
    await bootstrapWhatsAppCompanyLineSchema(pool);
    for (const statement of WHATSAPP_COMPANY_ACCESS_SCHEMA) await pool.query(statement);
    schemaReady = true;
  });

  afterAll(async () => {
    try {
      if (schemaReady) {
        await removeTenantData(tenantA, lineId, profileId);
        await removeTenantData(tenantA, otherLineId, otherProfileId);
        await removeTenantData(tenantB, lineId, profileId);
      }
    } finally {
      await pool.end();
    }
  });

  test('same tenant and provider IDs remain isolated by line, tenant and assignment', async () => {
    await seedLine(tenantA, lineId, profileId, accountId, '+12025550123', userA, 'A');
    await seedLine(tenantB, lineId, profileId, accountId, '+12025550123', userB, 'B');
    await seedLine(
      tenantA,
      otherLineId,
      otherProfileId,
      otherAccountId,
      '+12025550125',
      userC,
      'C',
    );

    const scopeA = {
      tenantId: tenantA,
      lineId,
      identityGeneration: 1,
      providerAccountReference: accountId,
    };
    const scopeB = { ...scopeA, tenantId: tenantB };
    const scopeC = {
      tenantId: tenantA,
      lineId: otherLineId,
      identityGeneration: 1,
      providerAccountReference: otherAccountId,
    };

    await expect(lines.listAssignedLines(tenantA, userA)).resolves.toHaveLength(1);
    await expect(lines.listAssignedLines(tenantA, userB)).resolves.toHaveLength(0);
    await expect(lines.listAssignedLines(tenantA, userC)).resolves.toHaveLength(1);
    await expect(lines.listAssignedLines(tenantB, userB)).resolves.toHaveLength(1);
    await expect(lines.listAssignedLines(tenantB, userA)).resolves.toHaveLength(0);
    await expect(lines.resolveActiveProviderAccount(tenantA, accountId)).resolves.toMatchObject({
      tenantId: tenantA,
      lineId,
      identityGeneration: 1,
    });
    await expect(lines.resolveActiveProviderAccount(tenantB, accountId)).resolves.toMatchObject({
      tenantId: tenantB,
      lineId,
      identityGeneration: 1,
    });
    await expect(
      lines.resolveActiveProviderAccount(tenantA, otherAccountId),
    ).resolves.toMatchObject({ tenantId: tenantA, lineId: otherLineId, identityGeneration: 1 });

    const chatsA = await data.listChats(scopeA, { platformUserId: userA });
    const chatsB = await data.listChats(scopeB, { platformUserId: userB });
    const chatsC = await data.listChats(scopeC, { platformUserId: userC });
    expect(chatsA.items).toMatchObject([{ id: chatId, title: 'Synthetic A group' }]);
    expect(chatsB.items).toMatchObject([{ id: chatId, title: 'Synthetic B group' }]);
    expect(chatsC.items).toMatchObject([{ id: chatId, title: 'Synthetic C group' }]);
    const memberSearch = { chatId, search: 'A sender' };
    const memberPage = await data.listContacts(scopeA, { platformUserId: userA }, memberSearch);
    expect(memberPage.items).toMatchObject([
      {
        chatId,
        contactId: '12025550124@s.whatsapp.net',
        observedName: 'Synthetic A sender',
        chatTitle: 'Synthetic A group',
      },
    ]);
    for (const [scope, user] of [
      [scopeB, userB],
      [scopeC, userC],
      [scopeA, userB],
    ] as const) {
      await expect(
        data.listContacts(scope, { platformUserId: user }, memberSearch),
      ).resolves.toEqual({
        items: [],
        nextCursor: null,
      });
    }
    await expect(
      data.listContacts(
        scopeA,
        { platformUserId: userA },
        { ...memberSearch, chatId: 'wrong@g.us' },
      ),
    ).resolves.toEqual({ items: [], nextCursor: null });
    for (const unavailableTitle of [null, chatId]) {
      await pool.query(
        `UPDATE leaf_whatsapp_company.chats SET title=$4
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1 AND chat_id=$3`,
        [tenantA, lineId, chatId, unavailableTitle],
      );
      const untitled = await data.listContacts(scopeA, { platformUserId: userA }, memberSearch);
      expect(untitled.items).toHaveLength(1);
      expect(untitled.items[0]).not.toHaveProperty('chatTitle');
    }
    await expect(data.listChats(scopeA, { platformUserId: userB })).resolves.toEqual({
      items: [],
      nextCursor: null,
    });
    await expect(data.listChats(scopeB, { platformUserId: userA })).resolves.toEqual({
      items: [],
      nextCursor: null,
    });
    await expect(data.listChats(scopeA, { platformUserId: userC })).resolves.toEqual({
      items: [],
      nextCursor: null,
    });
    await expect(data.listChats(scopeC, { platformUserId: userA })).resolves.toEqual({
      items: [],
      nextCursor: null,
    });

    await expect(
      data.readMessages(scopeA, { platformUserId: userA }, chatId),
    ).resolves.toMatchObject({
      items: [{ id: sourceMessageId, text: 'Tenant marker A' }],
    });
    await expect(
      data.readMessage(scopeA, { platformUserId: userA }, chatId, sourceMessageId),
    ).resolves.toMatchObject({
      id: sourceMessageId,
      text: 'Tenant marker A',
      replyTo: { messageId: 'previous-message' },
      replyText: 'Reply body A',
    });
    await pool.query(
      `UPDATE leaf_whatsapp_company.messages SET payload=payload-'replyText'
       WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1 AND NOT removed`,
      [tenantA, lineId],
    );
    const rolledBack = await data.readMessage(
      scopeA,
      { platformUserId: userA },
      chatId,
      sourceMessageId,
    );
    expect(rolledBack).toMatchObject({
      text: 'Tenant marker A',
      replyTo: { messageId: 'previous-message' },
    });
    expect(rolledBack).not.toHaveProperty('replyText');
    await expect(
      data.readMessage(scopeB, { platformUserId: userB }, chatId, sourceMessageId),
    ).resolves.toMatchObject({ replyText: 'Reply body B' });
    await pool.query(
      `UPDATE leaf_whatsapp_company.messages SET payload=jsonb_set(payload,'{replyText}','null'::jsonb)
       WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1 AND NOT removed`,
      [tenantB, lineId],
    );
    await expect(
      data.readMessage(scopeB, { platformUserId: userB }, chatId, sourceMessageId),
    ).resolves.toMatchObject({ replyText: null });
    expect(
      await data.readMessage(scopeA, { platformUserId: userA }, chatId, sourceMessageId),
    ).not.toHaveProperty('replyText');
    await expect(
      data.readMessage(scopeA, { platformUserId: userB }, chatId, sourceMessageId),
    ).rejects.toMatchObject({ code: 'MESSAGE_NOT_FOUND' });
    await expect(
      data.readMessage(scopeA, { platformUserId: userA }, 'other@g.us', sourceMessageId),
    ).rejects.toMatchObject({ code: 'MESSAGE_NOT_FOUND' });
    await expect(
      data.readMessage(scopeA, { platformUserId: userA }, chatId, 'missing'),
    ).rejects.toMatchObject({ code: 'MESSAGE_NOT_FOUND' });
    await pool.query(
      `INSERT INTO leaf_whatsapp_company.messages
         (tenant_id,line_id,identity_generation,chat_id,message_id,source_cursor,removed)
       VALUES ($1,$2,1,$3,'removed-quote',1,true)`,
      [tenantA, lineId, chatId],
    );
    await expect(
      data.readMessage(scopeA, { platformUserId: userA }, chatId, 'removed-quote'),
    ).rejects.toMatchObject({ code: 'MESSAGE_NOT_FOUND' });
    await expect(
      data.readMessages(scopeB, { platformUserId: userB }, chatId),
    ).resolves.toMatchObject({
      items: [{ id: sourceMessageId, text: 'Tenant marker B' }],
    });
    await expect(
      data.readMessages(scopeC, { platformUserId: userC }, chatId),
    ).resolves.toMatchObject({ items: [{ id: sourceMessageId, text: 'Tenant marker C' }] });
    await expect(
      data.readMessages(scopeA, { platformUserId: userB }, chatId),
    ).rejects.toMatchObject({
      code: 'CHAT_NOT_FOUND',
    });
    await expect(
      data.readMessages(scopeB, { platformUserId: userA }, chatId),
    ).rejects.toMatchObject({
      code: 'CHAT_NOT_FOUND',
    });
    await expect(
      data.readMessages(scopeA, { platformUserId: userC }, chatId),
    ).rejects.toMatchObject({ code: 'CHAT_NOT_FOUND' });
    await expect(
      data.readMessages(scopeC, { platformUserId: userA }, chatId),
    ).rejects.toMatchObject({ code: 'CHAT_NOT_FOUND' });

    const groupChatId = '12025550124-987654321@g.us';
    await pool.query(
      `INSERT INTO leaf_whatsapp_company.chats
        (tenant_id,line_id,identity_generation,chat_id,title,is_group)
       VALUES ($1,$2,1,$3,'Synthetic second group',true)`,
      [tenantA, lineId, groupChatId],
    );
    const searchTime = '2026-11-07T00:00:00Z';
    await pool.query(
      `INSERT INTO leaf_whatsapp_company.messages
        (tenant_id,line_id,identity_generation,chat_id,message_id,source_timestamp,source_cursor,payload)
       SELECT $1,$2,1,fixture.chat_id,fixture.id,$5::timestamptz,1,
         jsonb_build_object('chatId',fixture.chat_id,'id',fixture.id,
           'timestamp',$5::text,'fromMe',false,'text','Synthetic pagination needle')
       FROM (
         SELECT $3::text AS chat_id, 'page-' || n AS id FROM generate_series(1,49) n
         UNION ALL SELECT $3::text,'page-0'
         UNION ALL SELECT $4::text,'page-0'
       ) fixture`,
      [tenantA, lineId, chatId, groupChatId, searchTime],
    );
    const search = {
      search: 'PAGINATION NEEDLE',
      after: '2026-11-07T07:59:59+08:00',
      before: '2026-11-07T08:00:01+08:00',
    };
    const firstPage = await data.readMessages(
      scopeA,
      { platformUserId: userA },
      undefined,
      undefined,
      search,
    );
    expect(firstPage.items).toHaveLength(50);
    expect(firstPage.nextCursor).toEqual(expect.any(String));
    const cursor = firstPage.nextCursor ?? undefined;
    const secondPage = await data.readMessages(
      scopeA,
      { platformUserId: userA },
      undefined,
      cursor,
      search,
    );
    expect(secondPage.nextCursor).toBeNull();
    expect(secondPage.items).toHaveLength(1);
    const results = [...firstPage.items, ...secondPage.items];
    expect(new Set(results.map((item) => JSON.stringify([item.chatId, item.id]))).size).toBe(51);
    expect(
      new Set(results.filter((item) => item.id === 'page-0').map((item) => item.chatId)),
    ).toEqual(new Set([chatId, groupChatId]));
    await expect(
      data.readMessages(scopeA, { platformUserId: userA }, undefined, undefined, {
        after: search.after,
        before: search.before,
      }),
    ).resolves.toEqual({ items: firstPage.items, nextCursor: expect.any(String) });
    const singleChatPage = await data.readMessages(scopeA, { platformUserId: userA }, chatId);
    expect(singleChatPage.items).toHaveLength(50);
    expect(singleChatPage.nextCursor).toEqual(expect.any(String));
    await expect(
      data.readMessages(
        scopeA,
        { platformUserId: userA },
        chatId,
        singleChatPage.nextCursor ?? undefined,
      ),
    ).resolves.toMatchObject({
      items: [{ id: sourceMessageId, text: 'Tenant marker A' }],
      nextCursor: null,
    });
    await expect(
      data.readMessages(scopeB, { platformUserId: userB }, undefined, cursor, search),
    ).rejects.toMatchObject({ code: 'CURSOR_INVALID' });
    await expect(
      data.readMessages(scopeA, { platformUserId: userA }, chatId, cursor, search),
    ).rejects.toMatchObject({ code: 'CURSOR_INVALID' });
    await expect(
      data.readMessages(scopeA, { platformUserId: userA }, undefined, cursor, {
        ...search,
        search: 'other',
      }),
    ).rejects.toMatchObject({ code: 'CURSOR_INVALID' });
    await expect(
      data.readMessages(scopeA, { platformUserId: userB }, undefined, undefined, search),
    ).resolves.toEqual({ items: [], nextCursor: null });
  });
});

import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { WhatsAppCompanyLineAnalysisStore } from './analysis-store';
import { bootstrapWhatsAppCompanyLineSchema } from './postgres';
import { WhatsAppCompanyLineDataStore } from './line-data';
import { bootstrapSQL } from '../foundation/migration';
import { WhatsAppCompanyLineStore } from './store';

const integration = process.env.LEAF_WHATSAPP_PG_TEST === '1' ? describe : describe.skip;

integration('WhatsApp company-line data PostgreSQL integration', () => {
  const connection = {
    host: '127.0.0.1',
    port: 55439,
    database: 'leaf_foundation_test',
    user: 'leaf_test',
    password: 'isolated_local_test_only',
    max: 2,
    connectionTimeoutMillis: 3000,
  };
  const parent = new Pool(connection);
  const database = `g_company_search_${randomUUID().replace(/-/g, '')}`;
  const pool = new Pool({ ...connection, database });
  let databaseCreated = false;
  const tenantId = `company-line-data-${randomUUID()}`;
  const lineId = randomUUID();
  const accountId = randomUUID();
  const platformUserId = `company-line-data-user-${randomUUID()}`;
  const staffProfileId = randomUUID();
  const chatId = '12025550123@s.whatsapp.net';
  const lines = new WhatsAppCompanyLineStore(pool);
  const data = new WhatsAppCompanyLineDataStore(pool);
  const sourceScanId = randomUUID();
  const sourceLockKey = JSON.stringify([tenantId, lineId, 1]);
  const scope = {
    tenantId,
    lineId,
    identityGeneration: 1,
    providerAccountReference: accountId,
  };

  beforeAll(async () => {
    const probe = await parent.query<{ database: string; role: string }>(
      'SELECT current_database() AS database,current_user AS role',
    );
    if (probe.rows[0]?.database !== 'leaf_foundation_test' || probe.rows[0]?.role !== 'leaf_test') {
      throw new Error('ONLY_OWNED_ISOLATED_DATABASE_ALLOWED');
    }
    if (!/^g_company_search_[a-f0-9]{32}$/.test(database))
      throw new Error('INVALID_OWNED_DATABASE_NAME');
    await parent.query(`CREATE DATABASE ${database}`);
    databaseCreated = true;
    await pool.query(bootstrapSQL);
    await bootstrapWhatsAppCompanyLineSchema(pool);
  });

  test('alias removal clears only existing company projections and emits a remove event', async () => {
    const testTenant = `alias-removal-${randomUUID()}`;
    const testLine = randomUUID();
    const testAccount = randomUUID();
    const testScope = {
      tenantId: testTenant,
      lineId: testLine,
      identityGeneration: 1,
      providerAccountReference: testAccount,
    };
    const phone = '12025550001@s.whatsapp.net';
    const alias = '123456789@lid';
    const missing = '987654321@lid';
    const lockKey = JSON.stringify([testTenant, testLine, 1]);
    const client = await pool.connect();
    try {
      await client.query(
        `INSERT INTO leaf_whatsapp_company.lines (tenant_id,line_id,created_by_user_id,number_type) VALUES ($1,$2,'test','company')`,
        [testTenant, testLine],
      );
      await client.query(
        `INSERT INTO leaf_whatsapp_company.identity_generations
        (tenant_id,line_id,generation,lifecycle,e164_phone_number,provider_account_reference,
         evidence_source_kind,evidence_source_reference,identity_observed_at,verified_at,verified_by_user_id,verification_reference)
        VALUES ($1,$2,1,'active','+12025550001',$3,'isolated-provider-observation','synthetic:test',now(),now(),'test','synthetic:test')`,
        [testTenant, testLine, testAccount],
      );
      await client.query('SELECT pg_advisory_lock(hashtextextended($1,0))', [lockKey]);
      const initial = randomUUID();
      await data.beginSourceScan(testScope, initial, undefined, client);
      await data.capture(
        testScope,
        {
          messages: [
            {
              id: 'image',
              chatId: alias,
              timestamp: '2026-11-08T01:00:00Z',
              fromMe: false,
              text: 'synthetic',
            },
          ],
          removals: [],
          sourceCursor: 1,
        },
        initial,
        undefined,
        client,
      );
      const next = randomUUID();
      await data.beginSourceScan(testScope, next, undefined, client);
      await data.capture(
        testScope,
        {
          messages: [],
          removals: [{ chatId: phone, messageId: 'image' }],
          aliasRemovals: [
            { chatId: alias, messageId: 'image' },
            { chatId: missing, messageId: 'image' },
          ],
          sourceCursor: 0,
        },
        next,
        undefined,
        client,
      );
      const rows = await client.query(
        `SELECT chat_id,removed,payload FROM leaf_whatsapp_company.messages WHERE tenant_id=$1 AND line_id=$2 ORDER BY chat_id`,
        [testTenant, testLine],
      );
      expect(rows.rows).toEqual([
        { chat_id: phone, removed: true, payload: null },
        { chat_id: alias, removed: true, payload: null },
      ]);
      const events = await client.query(
        `SELECT source_id,operation FROM leaf_whatsapp_company.analysis_work_items WHERE tenant_id=$1 AND line_id=$2 AND operation='remove'`,
        [testTenant, testLine],
      );
      expect(events.rows).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            source_id: JSON.stringify([alias, 'image']),
            operation: 'remove',
          }),
        ]),
      );
      expect(events.rows).toHaveLength(2);
      const contacts = await client.query(
        'SELECT chat_id FROM leaf_whatsapp_company.contacts WHERE tenant_id=$1 AND line_id=$2',
        [testTenant, testLine],
      );
      expect(contacts.rows).toEqual([]);
      const missingChat = await client.query(
        'SELECT chat_id FROM leaf_whatsapp_company.chats WHERE tenant_id=$1 AND line_id=$2 AND chat_id=$3',
        [testTenant, testLine, missing],
      );
      expect(missingChat.rows).toEqual([]);
      const after = randomUUID();
      await data.beginSourceScan(testScope, after, undefined, client);
      await data.capture(
        testScope,
        {
          messages: [
            {
              id: 'image',
              chatId: missing,
              timestamp: '2026-11-08T01:01:00Z',
              fromMe: false,
              text: 'independent',
            },
          ],
          removals: [],
          sourceCursor: 2,
        },
        after,
        undefined,
        client,
      );
      const newMessage = await client.query(
        'SELECT removed,payload FROM leaf_whatsapp_company.messages WHERE tenant_id=$1 AND line_id=$2 AND chat_id=$3',
        [testTenant, testLine, missing],
      );
      expect(newMessage.rows).toEqual([
        { removed: false, payload: expect.objectContaining({ text: 'independent' }) },
      ]);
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
          [testTenant, testLine],
        );
      client.release();
    }
  });

  afterAll(async () => {
    await pool.end();
    try {
      if (databaseCreated) {
        await parent.query(`DROP DATABASE ${database}`);
        const remaining = await parent.query('SELECT datname FROM pg_database WHERE datname=$1', [
          database,
        ]);
        if (remaining.rows.length !== 0) throw new Error('OWNED_DATABASE_CLEANUP_FAILED');
      }
    } finally {
      await parent.end();
    }
  });

  test('captures, soft-removes, and reads line-owned messages without employee ownership fields', async () => {
    const verifiedAt = new Date().toISOString();
    await lines.createLine({
      tenantId,
      lineId,
      displayName: 'Synthetic company line',
      createdByUserId: 'synthetic-admin',
    });
    await lines.verifyIdentity(
      { tenantId, lineId },
      {
        verificationStatus: 'verified',
        tenantId,
        lineId,
        identityGeneration: 1,
        providerAccountReference: accountId,
        observedPhoneNumber: '+12025550123',
        observedAt: verifiedAt,
        sourceKind: 'isolated-provider-observation',
        sourceReference: `synthetic:${randomUUID()}`,
        verifiedAt,
        verifiedByUserId: 'synthetic-admin',
        verificationReference: `verification:${randomUUID()}`,
      },
    );
    const staffAuditAt = new Date().toISOString();
    await lines.saveStaffProfile({
      tenantId,
      staffProfileId,
      displayName: 'Synthetic line reader',
      platformUserId,
      status: 'active',
      sourceReference: `synthetic:${randomUUID()}`,
      auditId: randomUUID(),
      changedByUserId: 'synthetic-admin',
      reason: 'isolated read authorization test',
      occurredAt: staffAuditAt,
    });
    await lines.assignLine({
      tenantId,
      lineId,
      assignedStaffProfileId: staffProfileId,
      auditId: randomUUID(),
      changedByUserId: 'synthetic-admin',
      reason: 'isolated read authorization test',
      occurredAt: new Date(Date.parse(staffAuditAt) + 1).toISOString(),
    });

    await pool.query(
      `INSERT INTO leaf_foundation.identities
        (tenant_id,river_user_id,leaf_user_id,email,name,verified_at)
       VALUES ($1,$2,'41','reader@example.invalid','Synthetic reader',$3)`,
      [tenantId, platformUserId, verifiedAt],
    );
    await pool.query(
      `INSERT INTO leaf_foundation.memberships
        (tenant_id,river_user_id,group_id,name,roles,verified_at)
       VALUES ($1,$2,'764','Synthetic project','[]',$3)`,
      [tenantId, platformUserId, verifiedAt],
    );
    await pool.query(
      `INSERT INTO leaf_whatsapp_company.project_lines
        (tenant_id,group_id,line_id,enabled,is_default,revision)
       VALUES ($1,'764',$2,true,true,1)`,
      [tenantId, lineId],
    );

    const beginScanClient = await pool.connect();
    let beginLockHeld = false;
    try {
      await beginScanClient.query('SELECT pg_advisory_lock(hashtextextended($1,0))', [
        sourceLockKey,
      ]);
      beginLockHeld = true;
      await data.beginSourceScan(scope, sourceScanId, undefined, beginScanClient);
    } finally {
      try {
        if (beginLockHeld)
          await beginScanClient.query('SELECT pg_advisory_unlock(hashtextextended($1,0))', [
            sourceLockKey,
          ]);
      } finally {
        beginScanClient.release();
      }
    }

    const message = {
      id: 'source-message-1',
      chatId,
      chatTitle: 'Synthetic facilities contact',
      senderId: chatId,
      senderName: 'Synthetic facilities contact',
      timestamp: verifiedAt,
      fromMe: false,
      text: 'Synthetic quote review request.',
    };
    const sourceLockClient = await pool.connect();
    const wrongSourceLockKey = JSON.stringify([tenantId, randomUUID(), scope.identityGeneration]);
    let sourceLockHeld = false;
    let wrongSourceLockHeld = false;
    try {
      await sourceLockClient.query('SELECT pg_advisory_lock(hashtextextended($1,0))', [
        wrongSourceLockKey,
      ]);
      wrongSourceLockHeld = true;
      await expect(
        data.capture(
          scope,
          {
            messages: [],
            removals: [{ chatId, messageId: 'previously-removed-message' }],
            sourceCursor: 0,
          },
          sourceScanId,
          undefined,
          sourceLockClient,
        ),
      ).rejects.toMatchObject({ code: 'SOURCE_CAPTURE_LOCK_REQUIRED' });
      await sourceLockClient.query('SELECT pg_advisory_unlock(hashtextextended($1,0))', [
        wrongSourceLockKey,
      ]);
      wrongSourceLockHeld = false;

      await sourceLockClient.query('SELECT pg_advisory_lock(hashtextextended($1,0))', [
        sourceLockKey,
      ]);
      sourceLockHeld = true;
      await expect(
        data.capture(
          scope,
          {
            messages: [],
            removals: [{ chatId, messageId: 'previously-removed-message' }],
            sourceCursor: 0,
          },
          sourceScanId,
          undefined,
          sourceLockClient,
        ),
      ).resolves.toBeUndefined();
    } finally {
      try {
        if (sourceLockHeld)
          await sourceLockClient.query('SELECT pg_advisory_unlock(hashtextextended($1,0))', [
            sourceLockKey,
          ]);
        if (wrongSourceLockHeld)
          await sourceLockClient.query('SELECT pg_advisory_unlock(hashtextextended($1,0))', [
            wrongSourceLockKey,
          ]);
      } finally {
        sourceLockClient.release();
      }
    }

    await data.capture(
      scope,
      {
        messages: [message],
        removals: [{ chatId, messageId: 'previously-removed-message' }],
        sourceCursor: 1,
      },
      sourceScanId,
    );

    await data.capture(
      scope,
      {
        messages: [message],
        removals: [{ chatId, messageId: 'previously-removed-message' }],
        sourceCursor: 2,
      },
      sourceScanId,
    );
    const editedMessage = {
      ...message,
      timestamp: new Date(Date.parse(verifiedAt) + 1000).toISOString(),
      text: 'Synthetic quote review request, corrected. 水管漏水 50%_done',
      media: { type: 'image', caption: '天花板滲水 CompanyCaptionOnly' },
    };
    await data.capture(
      scope,
      { messages: [editedMessage], removals: [], sourceCursor: 3 },
      sourceScanId,
    );

    const resurrectedMessage = {
      ...message,
      id: 'previously-removed-message',
      text: 'A stale batch must not restore a removed message.',
    };
    await expect(
      data.capture(
        scope,
        {
          messages: [message, resurrectedMessage],
          removals: [],
          sourceCursor: 2,
        },
        sourceScanId,
      ),
    ).rejects.toMatchObject({ code: 'SOURCE_CURSOR_STALE' });

    await expect(
      data.capture(
        scope,
        {
          messages: [],
          removals: [{ chatId, messageId: message.id }],
          sourceCursor: 2,
        },
        sourceScanId,
      ),
    ).rejects.toMatchObject({ code: 'SOURCE_CURSOR_STALE' });

    await data.capture(
      scope,
      {
        messages: [
          {
            ...message,
            id: 'previously-removed-message',
            text: 'A same-cursor payload must not restore a removed message.',
          },
        ],
        removals: [],
        sourceCursor: 3,
      },
      sourceScanId,
    );

    const lateMessage = {
      ...message,
      id: 'late-arriving-older-message',
      timestamp: new Date(Date.parse(verifiedAt) - 60 * 60 * 1000).toISOString(),
      text: 'A late arrival with an earlier source timestamp.',
    };
    await data.capture(
      scope,
      { messages: [lateMessage], removals: [], sourceCursor: 4 },
      sourceScanId,
    );

    const finishScanClient = await pool.connect();
    let finishLockHeld = false;
    try {
      await finishScanClient.query('SELECT pg_advisory_lock(hashtextextended($1,0))', [
        sourceLockKey,
      ]);
      finishLockHeld = true;
      await data.finishSourceScan(scope, sourceScanId, undefined, finishScanClient);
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

    const access = { platformUserId };
    for (const search of ['水管漏水', 'corrected.', 'companycaptiononly', '50%_done']) {
      await expect(data.listChats(scope, access, { search })).resolves.toMatchObject({
        items: [{ id: chatId }],
        nextCursor: null,
      });
    }
    await expect(data.listChats(scope, access, { search: 'facil_ties' })).resolves.toEqual({
      items: [],
      nextCursor: null,
    });
    await expect(data.listChats(scope, access, { search: 'facilities%' })).resolves.toEqual({
      items: [],
      nextCursor: null,
    });
    await expect(
      data.listChats(scope, access, { search: 'CompanyCaptionOnly', includePreferences: true }),
    ).resolves.toMatchObject({ items: [{ id: chatId }] });
    await expect(data.listChats(scope, access)).resolves.toEqual({
      items: [
        {
          id: chatId,
          title: 'Synthetic facilities contact',
          lastMessageAt: expect.any(String),
          mode: null,
        },
      ],
      nextCursor: null,
    });
    await expect(
      data.listChats(scope, access, { includePreferences: true }),
    ).resolves.toMatchObject({
      items: [
        {
          id: chatId,
          preferences: {
            pinned: false,
            dailySummaryEnabled: false,
            unreadScope: 'captured_history',
          },
        },
      ],
      nextCursor: null,
    });
    await expect(data.readMessages(scope, access, chatId)).resolves.toEqual({
      items: [editedMessage, lateMessage],
      nextCursor: null,
    });
    const contactPage = await data.listContacts(scope, access, { chatId });
    expect(contactPage).toMatchObject({
      items: [
        {
          chatId,
          contactId: chatId,
          observedName: 'Synthetic facilities contact',
          lastSourceMessageId: editedMessage.id,
        },
      ],
      nextCursor: null,
    });
    expect(Date.parse(contactPage.items[0].firstSeenAt)).toBe(Date.parse(lateMessage.timestamp));
    expect(Date.parse(contactPage.items[0].lastSeenAt)).toBe(Date.parse(editedMessage.timestamp));

    const stored = await pool.query<{
      message_id: string;
      removed: boolean;
      payload: object | null;
    }>(
      `SELECT message_id,removed,payload FROM leaf_whatsapp_company.messages
       WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1 AND chat_id=$3
       ORDER BY message_id`,
      [tenantId, lineId, chatId],
    );
    expect(stored.rows).toHaveLength(3);
    expect(
      stored.rows.find(({ message_id }) => message_id === 'previously-removed-message'),
    ).toMatchObject({ removed: true, payload: null });
    expect(stored.rows.find(({ message_id }) => message_id === editedMessage.id)).toMatchObject({
      removed: false,
      payload: editedMessage,
    });
    const analysisWork = await pool.query<{
      source_kind: string;
      source_revision: string;
      source_id: string;
      operation: string;
    }>(
      `SELECT source_kind,source_revision,source_id,operation
       FROM leaf_whatsapp_company.analysis_work_items
       WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1`,
      [tenantId, lineId],
    );
    expect(analysisWork.rows).toHaveLength(4);
    expect(analysisWork.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source_kind: 'message',
          operation: 'remove',
          source_id: JSON.stringify([chatId, 'previously-removed-message']),
          source_revision: 'removed:0',
        }),
        expect.objectContaining({
          source_kind: 'message',
          operation: 'upsert',
          source_id: JSON.stringify([chatId, message.id]),
          source_revision: expect.stringMatching(/^[\da-f]{64}$/),
        }),
      ]),
    );
    const upsertRevisions = analysisWork.rows
      .filter((row) => row.operation === 'upsert')
      .map((row) => row.source_revision);
    expect(upsertRevisions).toHaveLength(3);
    expect(new Set(upsertRevisions).size).toBe(3);
    const ownershipColumns = await pool.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema='leaf_whatsapp_company' AND table_name='messages'`,
    );
    expect(ownershipColumns.rows.map(({ column_name }) => column_name)).not.toContain(
      'river_user_id',
    );
    await expect(
      lines.offboardPlatformUser({
        tenantId,
        platformUserId,
        changedByUserId: 'synthetic-admin',
        reason: 'verify company data retention after employee offboarding',
        occurredAt: new Date(Date.now() + 1000).toISOString(),
      }),
    ).resolves.toEqual({
      deactivatedProfiles: 1,
      unassignedLines: 1,
    });
    await expect(data.listChats(scope, access)).resolves.toEqual({ items: [], nextCursor: null });
    await expect(data.readChat(scope, access, chatId)).rejects.toMatchObject({
      code: 'CHAT_NOT_FOUND',
    });
    await expect(data.readMessages(scope, access, chatId)).rejects.toMatchObject({
      code: 'CHAT_NOT_FOUND',
    });
    await expect(data.listContacts(scope, access)).resolves.toEqual({
      items: [],
      nextCursor: null,
    });
    const retainedCompanyData = await pool.query<{
      contact_count: number;
      chat_count: number;
      message_count: number;
      source_state_count: number;
      work_count: number;
    }>(
      `SELECT
         (SELECT count(*)::int FROM leaf_whatsapp_company.contacts
           WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1) AS contact_count,
         (SELECT count(*)::int FROM leaf_whatsapp_company.chats
           WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1) AS chat_count,
         (SELECT count(*)::int FROM leaf_whatsapp_company.messages
           WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1) AS message_count,
         (SELECT count(*)::int FROM leaf_whatsapp_company.source_state
           WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1) AS source_state_count,
         (SELECT count(*)::int FROM leaf_whatsapp_company.analysis_work_items
           WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1) AS work_count`,
      [tenantId, lineId],
    );
    expect(retainedCompanyData.rows).toEqual([
      { contact_count: 1, chat_count: 1, message_count: 3, source_state_count: 1, work_count: 4 },
    ]);
    const companyAdminAccess = { platformUserId, companyAdminAuthorized: true as const };
    await expect(data.listChats(scope, companyAdminAccess)).resolves.toMatchObject({
      items: [{ id: chatId, title: 'Synthetic facilities contact' }],
    });
    await expect(data.readChat(scope, companyAdminAccess, chatId)).resolves.toMatchObject({
      id: chatId,
      title: 'Synthetic facilities contact',
      mode: null,
    });
    await expect(data.readMessages(scope, companyAdminAccess, chatId)).resolves.toMatchObject({
      items: [
        { id: editedMessage.id, text: editedMessage.text },
        { id: lateMessage.id, text: lateMessage.text },
      ],
    });
    await expect(data.listContacts(scope, companyAdminAccess)).resolves.toMatchObject({
      items: [
        {
          chatId,
          contactId: chatId,
          observedName: 'Synthetic facilities contact',
          lastSourceMessageId: editedMessage.id,
        },
      ],
      nextCursor: null,
    });
    await pool.query(
      `INSERT INTO leaf_whatsapp_company.chats
        (tenant_id,line_id,identity_generation,chat_id,title,is_group)
       SELECT $1,$2,1,'contact-pagination-' || series::text || '@s.whatsapp.net',
         'Pagination contact',false FROM generate_series(1,51) AS series`,
      [tenantId, lineId],
    );
    await pool.query(
      `INSERT INTO leaf_whatsapp_company.contacts
        (tenant_id,line_id,identity_generation,chat_id,contact_id,observed_name,
         first_seen_at,last_seen_at,last_source_message_id)
       SELECT $1,$2,1,'contact-pagination-' || series::text || '@s.whatsapp.net',
         'shared-contact-id','Pagination contact',$3::timestamptz,$3::timestamptz,
         'pagination-message-' || series::text
       FROM generate_series(1,51) AS series`,
      [tenantId, lineId, '2026-10-12T08:00:00.000Z'],
    );
    const contactFirstPage = await data.listContacts(scope, companyAdminAccess, {
      search: 'Pagination contact',
    });
    expect(contactFirstPage.items).toHaveLength(50);
    expect(contactFirstPage.nextCursor).not.toBeNull();
    const contactSecondPage = await data.listContacts(scope, companyAdminAccess, {
      search: 'Pagination contact',
      cursor: contactFirstPage.nextCursor ?? undefined,
    });
    expect(contactSecondPage.items).toHaveLength(1);
    expect(contactSecondPage.nextCursor).toBeNull();
    expect(
      new Set([...contactFirstPage.items, ...contactSecondPage.items].map(({ chatId }) => chatId))
        .size,
    ).toBe(51);
    const analysis = new WhatsAppCompanyLineAnalysisStore(pool);
    await expect(
      analysis.claimNext(tenantId, `synthetic-analysis-worker-${randomUUID()}`, 30_000),
    ).resolves.toMatchObject({
      tenantId,
      lineId,
      identityGeneration: 1,
      sourceKind: 'message',
    });

    const contactScanId = randomUUID();
    const contactScanClient = await pool.connect();
    let contactScanLockHeld = false;
    try {
      await contactScanClient.query('SELECT pg_advisory_lock(hashtextextended($1,0))', [
        sourceLockKey,
      ]);
      contactScanLockHeld = true;
      await data.beginSourceScan(scope, contactScanId, undefined, contactScanClient);
    } finally {
      try {
        if (contactScanLockHeld)
          await contactScanClient.query('SELECT pg_advisory_unlock(hashtextextended($1,0))', [
            sourceLockKey,
          ]);
      } finally {
        contactScanClient.release();
      }
    }
    const groupChatId = '12025550123-67890@g.us';
    const newestContactMessage = {
      ...lateMessage,
      id: 'newest-contact-observation',
      chatId: groupChatId,
      chatTitle: 'Facilities group',
      senderId: '12025550123@s.whatsapp.net',
      senderName: 'Current contact name',
      timestamp: '2026-10-12T10:00:00.000Z',
    };
    await data.capture(
      scope,
      { messages: [newestContactMessage], removals: [], sourceCursor: 5 },
      contactScanId,
    );
    await data.capture(
      scope,
      {
        messages: [
          {
            ...newestContactMessage,
            id: 'older-contact-observation',
            senderName: 'Older contact name',
            timestamp: '2026-10-11T10:00:00.000Z',
          },
        ],
        removals: [],
        sourceCursor: 6,
      },
      contactScanId,
    );
    await data.capture(
      scope,
      {
        messages: [
          {
            ...newestContactMessage,
            id: 'newer-contact-message-without-name',
            senderName: undefined,
            timestamp: '2026-10-12T10:30:00.000Z',
          },
          {
            ...newestContactMessage,
            id: 'older-contact-name-in-same-batch',
            senderName: 'Stale same-batch contact name',
            timestamp: '2026-10-12T09:30:00.000Z',
          },
        ],
        removals: [],
        sourceCursor: 7,
      },
      contactScanId,
    );
    const lateNameContact = {
      ...newestContactMessage,
      id: 'nameless-contact-observed-first',
      senderId: '12025550999@s.whatsapp.net',
      senderName: undefined,
      timestamp: '2026-10-12T10:30:00.000Z',
    };
    await data.capture(
      scope,
      { messages: [lateNameContact], removals: [], sourceCursor: 8 },
      contactScanId,
    );
    await data.capture(
      scope,
      {
        messages: [
          {
            ...lateNameContact,
            id: 'older-contact-name-arrived-later',
            senderName: 'Late source contact name',
            timestamp: '2026-10-12T09:30:00.000Z',
          },
        ],
        removals: [],
        sourceCursor: 9,
      },
      contactScanId,
    );
    await pool.query(
      `UPDATE leaf_whatsapp_company.contacts
       SET observed_name_at=NULL,observed_name_message_id=NULL
       WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1
         AND chat_id=$3 AND contact_id=$4`,
      [tenantId, lineId, groupChatId, newestContactMessage.senderId],
    );
    await bootstrapWhatsAppCompanyLineSchema(pool);
    await data.capture(
      scope,
      {
        messages: [
          {
            ...newestContactMessage,
            id: 'newer-name-before-latest-nameless-message',
            senderName: 'Middle contact name',
            timestamp: '2026-10-12T10:15:00.000Z',
          },
        ],
        removals: [],
        sourceCursor: 10,
      },
      contactScanId,
    );
    await expect(
      data.listContacts(scope, companyAdminAccess, { chatId: groupChatId }),
    ).resolves.toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({
          contactId: newestContactMessage.senderId,
          observedName: 'Current contact name',
        }),
        expect.objectContaining({
          contactId: lateNameContact.senderId,
          observedName: 'Late source contact name',
        }),
      ]),
    });
    const finishContactScanClient = await pool.connect();
    let finishContactScanLockHeld = false;
    try {
      await finishContactScanClient.query('SELECT pg_advisory_lock(hashtextextended($1,0))', [
        sourceLockKey,
      ]);
      finishContactScanLockHeld = true;
      await data.finishSourceScan(scope, contactScanId, undefined, finishContactScanClient);
    } finally {
      try {
        if (finishContactScanLockHeld)
          await finishContactScanClient.query('SELECT pg_advisory_unlock(hashtextextended($1,0))', [
            sourceLockKey,
          ]);
      } finally {
        finishContactScanClient.release();
      }
    }

    const redactionScanId = randomUUID();
    const redactionScanClient = await pool.connect();
    let redactionScanLockHeld = false;
    try {
      await redactionScanClient.query('SELECT pg_advisory_lock(hashtextextended($1,0))', [
        sourceLockKey,
      ]);
      redactionScanLockHeld = true;
      await data.beginSourceScan(scope, redactionScanId, undefined, redactionScanClient);
    } finally {
      try {
        if (redactionScanLockHeld)
          await redactionScanClient.query('SELECT pg_advisory_unlock(hashtextextended($1,0))', [
            sourceLockKey,
          ]);
      } finally {
        redactionScanClient.release();
      }
    }
    await data.capture(
      scope,
      {
        messages: [],
        removals: [
          { chatId: groupChatId, messageId: lateNameContact.id },
          { chatId: groupChatId, messageId: 'older-contact-name-arrived-later' },
        ],
        sourceCursor: 11,
      },
      redactionScanId,
    );
    const contactsAfterSourceRedaction = await data.listContacts(scope, companyAdminAccess, {
      chatId: groupChatId,
    });
    expect(contactsAfterSourceRedaction.items.map(({ contactId }) => contactId)).toEqual([
      newestContactMessage.senderId,
    ]);
    const remainingGroupContacts = await pool.query<{
      contact_id: string;
      observed_name: string | null;
    }>(
      `SELECT contact_id,observed_name FROM leaf_whatsapp_company.contacts
       WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=1 AND chat_id=$3
       ORDER BY contact_id`,
      [tenantId, lineId, groupChatId],
    );
    expect(remainingGroupContacts.rows).toEqual([
      { contact_id: newestContactMessage.senderId, observed_name: 'Current contact name' },
    ]);

    const rolledOver = await lines.rollOverIdentity(
      { tenantId, lineId },
      {
        auditId: randomUUID(),
        changedByUserId: 'synthetic-admin',
        reason: 'isolated phone identity rollover test',
        occurredAt: new Date(Date.now() + 2000).toISOString(),
      },
    );
    expect(rolledOver.previousGeneration).toMatchObject({
      identityGeneration: 1,
      lifecycle: 'retired',
      phoneIdentity: { e164PhoneNumber: '+12025550123' },
    });
    expect(rolledOver.nextGeneration).toMatchObject({
      identityGeneration: 2,
      lifecycle: 'pending_verification',
    });
    const retainedHistory = await pool.query<{ identity_generation: number; count: number }>(
      `SELECT identity_generation,count(*)::int AS count
       FROM leaf_whatsapp_company.messages WHERE tenant_id=$1 AND line_id=$2
       GROUP BY identity_generation ORDER BY identity_generation`,
      [tenantId, lineId],
    );
    expect(retainedHistory.rows).toEqual([{ identity_generation: 1, count: 10 }]);
  });

  test('searches content across pages while enforcing line, tenant, lifecycle and reader boundaries', async () => {
    const searchTenant = randomUUID();
    const searchLine = randomUUID();
    const reader = {
      platformUserId: 'synthetic-search-reader',
      companyAdminAuthorized: true as const,
    };
    const makeScope = async (tenant: string, line: string, phone: string) => {
      const providerAccountReference = randomUUID();
      const at = new Date().toISOString();
      await lines.createLine({
        tenantId: tenant,
        lineId: line,
        createdByUserId: reader.platformUserId,
      });
      await lines.verifyIdentity(
        { tenantId: tenant, lineId: line },
        {
          verificationStatus: 'verified',
          tenantId: tenant,
          lineId: line,
          identityGeneration: 1,
          providerAccountReference,
          observedPhoneNumber: phone,
          observedAt: at,
          sourceKind: 'isolated-provider-observation',
          sourceReference: `synthetic:${randomUUID()}`,
          verifiedAt: at,
          verifiedByUserId: reader.platformUserId,
          verificationReference: randomUUID(),
        },
      );
      return { tenantId: tenant, lineId: line, identityGeneration: 1, providerAccountReference };
    };
    const primary = await makeScope(searchTenant, searchLine, '+12025550201');
    const sibling = await makeScope(searchTenant, randomUUID(), '+12025550202');
    const foreign = await makeScope(randomUUID(), searchLine, '+12025550201');
    const seed = async (target: typeof primary, text: string, count: number) => {
      const messages = Array.from({ length: count }, (_, index) => ({
        id: `search-${index}`,
        chatId: `1202556${String(index).padStart(4, '0')}@g.us`,
        chatTitle: 'Synthetic conversation',
        timestamp: '2026-11-01T00:00:00.000Z',
        fromMe: false,
        text,
      }));
      const values = [
        target.tenantId,
        target.lineId,
        target.identityGeneration,
        JSON.stringify(messages),
      ];
      await pool.query(
        `INSERT INTO leaf_whatsapp_company.chats
          (tenant_id,line_id,identity_generation,chat_id,title,is_group)
         SELECT $1,$2,$3,m->>'chatId',m->>'chatTitle',true FROM jsonb_array_elements($4::jsonb) m`,
        values,
      );
      await pool.query(
        `INSERT INTO leaf_whatsapp_company.messages
          (tenant_id,line_id,identity_generation,chat_id,message_id,source_timestamp,source_cursor,payload)
         SELECT $1,$2,$3,m->>'chatId',m->>'id',(m->>'timestamp')::timestamptz,1,m
         FROM jsonb_array_elements($4::jsonb) m`,
        values,
      );
      return messages.map((message) => message.chatId).reverse();
    };
    const expected = await seed(primary, '獨立搜尋 BatchBodyOnly', 65);
    await seed(sibling, 'ForeignLineOnly', 1);
    await seed(foreign, 'ForeignTenantOnly', 1);
    const first = await data.listChats(primary, reader, { search: '獨立搜尋' });
    expect(first.items.map((chat) => chat.id)).toEqual(expected.slice(0, 50));
    if (!first.nextCursor) throw new Error('SEARCH_TEST_REQUIRES_NEXT_CURSOR');
    const second = await data.listChats(primary, reader, {
      search: '獨立搜尋',
      cursor: first.nextCursor,
    });
    expect(second.items.map((chat) => chat.id)).toEqual(expected.slice(50));
    expect(second.nextCursor).toBeNull();
    for (const search of ['ForeignLineOnly', 'ForeignTenantOnly']) {
      await expect(data.listChats(primary, reader, { search })).resolves.toEqual({
        items: [],
        nextCursor: null,
      });
    }
    await expect(
      data.listChats(sibling, reader, { search: 'ForeignLineOnly' }),
    ).resolves.toMatchObject({ items: [{ id: expected[64] }] });
    await expect(
      data.listChats(foreign, reader, { search: 'ForeignTenantOnly' }),
    ).resolves.toMatchObject({ items: [{ id: expected[64] }] });
    await expect(
      data.listChats(
        primary,
        { platformUserId: reader.platformUserId },
        { search: 'BatchBodyOnly' },
      ),
    ).resolves.toEqual({ items: [], nextCursor: null });
    await expect(
      data.listChats(primary, reader, { search: 'other', cursor: first.nextCursor }),
    ).rejects.toMatchObject({ code: 'CURSOR_INVALID' });
    await lines.rollOverIdentity(
      { tenantId: primary.tenantId, lineId: primary.lineId },
      {
        auditId: randomUUID(),
        changedByUserId: reader.platformUserId,
        reason: 'Synthetic search lifecycle verification',
        occurredAt: new Date(Date.now() + 1000).toISOString(),
      },
    );
    await expect(data.listChats(primary, reader, { search: 'BatchBodyOnly' })).resolves.toEqual({
      items: [],
      nextCursor: null,
    });
  });
});

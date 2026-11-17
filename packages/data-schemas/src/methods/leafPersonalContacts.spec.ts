import { createHash } from 'node:crypto';
import { MAX_LEAF_PERSONAL_CONTACT_CARD_IMAGE_BYTES } from 'librechat-data-provider';
import type { LeafPersonalContactsClient, LeafPersonalContactsPool } from './leafPersonalContacts';
import { LeafPersonalContactsError, LeafPersonalContactsStore } from './leafPersonalContacts';

const owner = { tenantId: 'contacts-test-tenant', riverUserId: 'synthetic-owner' };
const contactId = 'fd6d2a73-7758-4a46-a87f-c41f7b276f83';
const row = {
  contact_id: contactId,
  display_name: 'Lin Shih Wei',
  organization: 'Lian Shun Technology',
  job_title: 'General Manager',
  phones: [{ label: 'Mobile', value: '+60 16 415 4938' }],
  emails: [{ value: 'linsw@example.test' }],
  addresses: [{ value: 'Synthetic business address' }],
  websites: [],
  source_kind: 'business_card',
  source_image_mime_type: null,
  relationship_roles: ['customer', 'committee member'],
  created_at: '2026-11-17T01:02:03.123456Z',
  updated_at: '2026-11-17T01:02:03.123456Z',
};

function fakeClient(responses: object[][] = []) {
  const calls: Array<{ sql: string; values?: unknown[] }> = [];
  let index = 0;
  const client: LeafPersonalContactsClient = {
    async query<Row extends object = object>(sql: string, values?: unknown[]) {
      calls.push({ sql, values });
      const rows = responses[index] ?? [];
      index += 1;
      return { rows: rows as Row[], rowCount: rows.length };
    },
    release: jest.fn(),
  };
  const pool: LeafPersonalContactsPool = { connect: async () => client };
  return { client, pool, calls };
}

describe('LeafPersonalContactsStore', () => {
  test('bootstraps additive owner-private storage and indexes', async () => {
    const fake = fakeClient();
    const store = new LeafPersonalContactsStore(fake.pool);
    await store.bootstrap();
    const statements = fake.calls.map(({ sql }) => sql);
    expect(statements[0]).toBe('BEGIN');
    expect(statements[1]).toContain(
      "pg_advisory_xact_lock(hashtext('leaf_contacts.personal_contacts.bootstrap'))",
    );
    expect(statements[2]).toBe('CREATE SCHEMA IF NOT EXISTS leaf_contacts');
    expect(statements[3]).toContain('CREATE TABLE IF NOT EXISTS leaf_contacts.personal_contacts');
    expect(statements[3]).toContain('PRIMARY KEY (tenant_id,river_user_id,contact_id)');
    expect(statements[3]).toContain("source_kind IN ('manual','business_card')");
    expect(statements).toContainEqual(
      expect.stringContaining(
        'CREATE TABLE IF NOT EXISTS leaf_contacts.personal_contact_source_images',
      ),
    );
    expect(statements.join('\n')).toContain(
      `octet_length(image_bytes) BETWEEN 1 AND ${MAX_LEAF_PERSONAL_CONTACT_CARD_IMAGE_BYTES}`,
    );
    expect(statements).toContainEqual(
      expect.stringContaining('ADD COLUMN IF NOT EXISTS assistant_operation_key'),
    );
    expect(statements).toContainEqual(
      expect.stringContaining('ADD COLUMN IF NOT EXISTS assistant_payload_hash'),
    );
    expect(statements).toContainEqual(
      expect.stringContaining('ADD CONSTRAINT personal_contact_source_images_size_limit'),
    );
    expect(statements).toContainEqual(expect.stringContaining('CHECK (octet_length(image_bytes)'));
    expect(statements).toContainEqual(expect.stringContaining('USING GIN (phone_keys)'));
    expect(statements).toContainEqual(expect.stringContaining('USING GIN (email_keys)'));
    expect(statements[statements.length - 1]).toBe('COMMIT');
    expect(statements.join('\n')).not.toMatch(/DROP TABLE|DROP COLUMN|DELETE FROM/i);
  });

  test('rejects a request-supplied invalid owner before connecting', async () => {
    const fake = fakeClient();
    const pool = { ...fake.pool, connect: jest.fn(fake.pool.connect) };
    const store = new LeafPersonalContactsStore(pool);
    await expect(
      store.get({ tenantId: ' ', riverUserId: owner.riverUserId }, contactId, async () => {}),
    ).rejects.toMatchObject({ code: 'LEAF_PERSONAL_CONTACTS_INVALID_OWNER' });
    expect(pool.connect).not.toHaveBeenCalled();
  });

  test('persists source provenance separately from relationship roles and derives exact keys', async () => {
    const fake = fakeClient([[], [row], []]);
    const store = new LeafPersonalContactsStore(fake.pool);
    const authorize = jest.fn(async () => {});
    const input = {
      displayName: 'Lin Shih Wei',
      organization: 'Lian Shun Technology',
      jobTitle: 'General Manager',
      phones: [{ label: 'Mobile', value: '+60 16 415 4938' }],
      emails: [{ value: 'LinSW@Example.Test' }],
      sourceKind: 'business_card' as const,
      relationshipRoles: ['customer', 'committee member'],
    };
    await expect(store.create(owner, contactId, input, authorize)).resolves.toMatchObject({
      id: contactId,
      sourceKind: 'business_card',
      relationshipRoles: ['customer', 'committee member'],
    });
    const insert = fake.calls[1];
    expect(insert.sql).toContain('source_kind,source_image_mime_type,relationship_roles');
    expect(insert.values?.slice(0, 3)).toEqual([owner.tenantId, owner.riverUserId, contactId]);
    expect(insert.values?.[10]).toEqual(['60164154938']);
    expect(insert.values?.[11]).toEqual(['linsw@example.test']);
    expect(insert.values?.[12]).toBe('business_card');
    expect(insert.values?.[13]).toBeNull();
    expect(insert.values?.[14]).toBe(JSON.stringify(['customer', 'committee member']));
    expect(authorize).toHaveBeenCalledTimes(2);
    expect(fake.client.release).toHaveBeenCalledWith(false);
  });

  test('returns a replayed assistant create by owner and operation key, but rejects a changed payload', async () => {
    const input = {
      displayName: 'Lin Shih Wei',
      sourceKind: 'business_card' as const,
      relationshipRoles: ['customer'],
    };
    const key = 'a'.repeat(64);
    const payloadHash = createHash('sha256')
      .update(
        JSON.stringify({
          displayName: input.displayName,
          organization: null,
          jobTitle: null,
          phones: [],
          emails: [],
          addresses: [],
          websites: [],
          phoneKeys: [],
          emailKeys: [],
          sourceKind: input.sourceKind,
          sourceImage: null,
          relationshipRoles: input.relationshipRoles,
        }),
      )
      .digest('hex');
    const fake = fakeClient([[], [], [{ ...row, assistant_payload_hash: payloadHash }], []]);
    const store = new LeafPersonalContactsStore(fake.pool);
    await expect(store.create(owner, contactId, input, async () => {}, key)).resolves.toMatchObject(
      {
        id: contactId,
      },
    );
    expect(fake.calls[1].sql).toContain(
      'ON CONFLICT (tenant_id,river_user_id,assistant_operation_key)',
    );
    expect(fake.calls[1].values?.slice(-2)).toEqual([key, payloadHash]);
    expect(fake.calls[2].values).toEqual([owner.tenantId, owner.riverUserId, key]);

    const changed = fakeClient([[], [], [{ ...row, assistant_payload_hash: 'b'.repeat(64) }], []]);
    const changedStore = new LeafPersonalContactsStore(changed.pool);
    await expect(
      changedStore.create(owner, contactId, input, async () => {}, key),
    ).rejects.toMatchObject({
      code: 'LEAF_PERSONAL_CONTACT_IDEMPOTENCY_CONFLICT',
    });
  });

  test('stores the original card image with the contact in the same authorized transaction', async () => {
    const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
    const fake = fakeClient([[], [row], []]);
    const store = new LeafPersonalContactsStore(fake.pool);
    const authorize = jest.fn(async () => {});
    const sourceImage = { mimeType: 'image/jpeg' as const, bytes };
    await expect(
      store.create(
        owner,
        contactId,
        {
          displayName: 'Lin Shih Wei',
          sourceKind: 'business_card',
          relationshipRoles: ['customer'],
        },
        authorize,
        'a'.repeat(64),
        sourceImage,
      ),
    ).resolves.toMatchObject({ id: contactId });
    expect(fake.calls[2].sql).toContain('INSERT INTO leaf_contacts.personal_contact_source_images');
    expect(fake.calls[2].values).toEqual([
      owner.tenantId,
      owner.riverUserId,
      contactId,
      'image/jpeg',
      bytes,
    ]);
    expect(fake.calls.map(({ sql }) => sql)).toEqual([
      'BEGIN',
      expect.stringContaining('INSERT INTO leaf_contacts.personal_contacts'),
      expect.stringContaining('INSERT INTO leaf_contacts.personal_contact_source_images'),
      'COMMIT',
    ]);
    expect(authorize).toHaveBeenCalledTimes(2);
  });

  test('rejects an oversized card image before opening a database transaction', async () => {
    const fake = fakeClient();
    const connect = jest.fn(fake.pool.connect);
    const store = new LeafPersonalContactsStore({ ...fake.pool, connect });
    await expect(
      store.create(
        owner,
        contactId,
        { displayName: 'Lin Shih Wei', sourceKind: 'business_card' },
        async () => {},
        undefined,
        {
          mimeType: 'image/jpeg',
          bytes: new Uint8Array(MAX_LEAF_PERSONAL_CONTACT_CARD_IMAGE_BYTES + 1),
        },
      ),
    ).rejects.toMatchObject({ code: 'LEAF_PERSONAL_CONTACTS_INVALID_INPUT' });
    expect(connect).not.toHaveBeenCalled();
  });

  test('reads the saved card image only within its owner scope and authorization transaction', async () => {
    const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
    const fake = fakeClient([[], [{ mime_type: 'image/jpeg', image_bytes: bytes }], []]);
    const store = new LeafPersonalContactsStore(fake.pool);
    const authorize = jest.fn(async () => {});
    await expect(store.getSourceImage(owner, contactId, authorize)).resolves.toEqual({
      mimeType: 'image/jpeg',
      bytes,
    });
    expect(fake.calls[1].sql).toContain('AND octet_length(image_bytes) <= $4');
    expect(fake.calls[1].values).toEqual([
      owner.tenantId,
      owner.riverUserId,
      contactId,
      MAX_LEAF_PERSONAL_CONTACT_CARD_IMAGE_BYTES,
    ]);
    expect(authorize).toHaveBeenCalledTimes(2);
  });

  test('does not return an oversized image left by an older schema version', async () => {
    const fake = fakeClient([
      [],
      [
        {
          mime_type: 'image/jpeg',
          image_bytes: new Uint8Array(MAX_LEAF_PERSONAL_CONTACT_CARD_IMAGE_BYTES + 1),
        },
      ],
      [],
    ]);
    const store = new LeafPersonalContactsStore(fake.pool);
    await expect(store.getSourceImage(owner, contactId, async () => {})).rejects.toMatchObject({
      code: 'LEAF_PERSONAL_CONTACT_ROW_INVALID',
    });
  });

  test('scope filters and duplicate suggestions by the authenticated owner without merging', async () => {
    const duplicate = {
      contact_id: contactId,
      display_name: 'Lin Shih Wei',
      organization: 'Lian Shun Technology',
      phone_match: true,
      email_match: false,
    };
    const fake = fakeClient([[], [], [], [], [duplicate], []]);
    const store = new LeafPersonalContactsStore(fake.pool);
    const authorize = jest.fn(async () => {});
    await expect(store.get(owner, contactId, authorize)).rejects.toMatchObject({
      code: 'LEAF_PERSONAL_CONTACT_NOT_FOUND',
    });
    await expect(
      store.findDuplicates(
        owner,
        [{ value: '+60 (16) 415-4938' }],
        [{ value: 'LINsw@example.test' }],
        authorize,
      ),
    ).resolves.toEqual([
      {
        id: contactId,
        displayName: 'Lin Shih Wei',
        organization: 'Lian Shun Technology',
        matchedFields: ['phone'],
      },
    ]);
    expect(fake.calls[4].values?.slice(0, 2)).toEqual([owner.tenantId, owner.riverUserId]);
    expect(fake.calls[4].values?.[2]).toEqual(['60164154938']);
    expect(fake.calls[4].values?.[3]).toEqual(['linsw@example.test']);
    expect(fake.calls[4].sql).toContain('phone_keys && $3::text[] OR email_keys && $4::text[]');
    expect(fake.calls[4].sql).not.toMatch(/INSERT|UPDATE|DELETE/i);
  });

  test('uses an owner/search-bound cursor and returns the next contacts page', async () => {
    const nextRow = {
      ...row,
      contact_id: 'ac349bf1-4b50-4a3a-8db9-ae46a07dd5f6',
      updated_at: '2026-11-16T01:02:03.123456Z',
    };
    const fake = fakeClient([[], [row, nextRow], [], [], [nextRow], []]);
    const store = new LeafPersonalContactsStore(fake.pool);
    const authorize = jest.fn(async () => {});
    const first = await store.list(owner, 'Lin', 1, undefined, authorize);
    expect(first.items.map((item) => item.id)).toEqual([contactId]);
    expect(first.nextCursor).toBeTruthy();
    expect(fake.calls[1].values?.slice(0, 4)).toEqual([
      owner.tenantId,
      owner.riverUserId,
      'Lin',
      '%Lin%',
    ]);
    const second = await store.list(owner, 'Lin', 1, first.nextCursor ?? undefined, authorize);
    expect(second.items.map((item) => item.id)).toEqual([nextRow.contact_id]);
    expect(second.nextCursor).toBeNull();
    expect(fake.calls[4].values?.[4]).toBe(row.updated_at);
    expect(fake.calls[4].values?.[5]).toBe(contactId);
    expect(authorize).toHaveBeenCalledTimes(4);
  });

  test('rejects a cursor from another owner or search before connecting', async () => {
    const nextRow = { ...row, contact_id: 'ac349bf1-4b50-4a3a-8db9-ae46a07dd5f6' };
    const fake = fakeClient([[], [row, nextRow], []]);
    const store = new LeafPersonalContactsStore(fake.pool);
    const page = await store.list(owner, 'Lin', 1, undefined, async () => {});
    expect(page.nextCursor).toBeTruthy();
    const connect = jest.fn(fake.pool.connect);
    const otherStore = new LeafPersonalContactsStore({ connect });
    await expect(
      otherStore.list(owner, 'Wei', 1, page.nextCursor ?? undefined, async () => {}),
    ).rejects.toMatchObject({ code: 'LEAF_PERSONAL_CONTACTS_INVALID_CURSOR' });
    await expect(
      otherStore.list(
        { ...owner, riverUserId: 'another-owner' },
        'Lin',
        1,
        page.nextCursor ?? undefined,
        async () => {},
      ),
    ).rejects.toMatchObject({ code: 'LEAF_PERSONAL_CONTACTS_INVALID_CURSOR' });
    expect(connect).not.toHaveBeenCalled();
  });

  test('update cannot change immutable source provenance and can clear optional fields', async () => {
    const fake = fakeClient([[], [row], []]);
    const store = new LeafPersonalContactsStore(fake.pool);
    await expect(
      store.update(owner, contactId, { sourceKind: 'manual' } as never, async () => {}),
    ).rejects.toMatchObject({ code: 'LEAF_PERSONAL_CONTACTS_INVALID_INPUT' });
    expect(fake.calls).toHaveLength(0);
    const authorize = jest.fn(async () => {});
    await store.update(owner, contactId, { organization: null, phones: [] }, authorize);
    const update = fake.calls[1];
    expect(update.sql).toContain('organization=$4');
    expect(update.sql).toContain('phones=$6::jsonb');
    expect(update.sql).toContain('phone_keys=$5');
    expect(update.sql.split(' WHERE ')[0]).not.toMatch(/source_kind/i);
    expect(update.values).toEqual([owner.tenantId, owner.riverUserId, contactId, null, [], '[]']);
    expect(authorize).toHaveBeenCalledTimes(2);
  });

  test('deletes only the matching authenticated owner record and rechecks authorization', async () => {
    const fake = fakeClient([[], [{ contact_id: contactId }], []]);
    const store = new LeafPersonalContactsStore(fake.pool);
    const authorize = jest.fn(async () => {});
    await expect(store.delete(owner, contactId, authorize)).resolves.toBeUndefined();
    expect(fake.calls[1].sql).toContain('DELETE FROM leaf_contacts.personal_contacts');
    expect(fake.calls[1].values).toEqual([owner.tenantId, owner.riverUserId, contactId]);
    expect(authorize).toHaveBeenCalledTimes(2);
  });

  test('rechecks session authorization before commit and rolls back when it changes', async () => {
    const fake = fakeClient([[], [row], []]);
    const store = new LeafPersonalContactsStore(fake.pool);
    let checks = 0;
    const authorize = jest.fn(async () => {
      checks += 1;
      if (checks === 2) throw new Error('SESSION_CHANGED');
    });
    await expect(store.get(owner, contactId, authorize)).rejects.toThrow('SESSION_CHANGED');
    expect(fake.calls.map(({ sql }) => sql)).toEqual([
      'BEGIN',
      expect.stringContaining('SELECT'),
      'ROLLBACK',
    ]);
  });

  test('rejects malformed identifiers and contact input before connecting', async () => {
    const fake = fakeClient();
    const pool = { ...fake.pool, connect: jest.fn(fake.pool.connect) };
    const store = new LeafPersonalContactsStore(pool);
    await expect(
      store.create(
        owner,
        'not-a-uuid',
        { displayName: 'Test', sourceKind: 'manual' },
        async () => {},
      ),
    ).rejects.toBeInstanceOf(LeafPersonalContactsError);
    await expect(
      store.create(owner, contactId, { displayName: '', sourceKind: 'manual' }, async () => {}),
    ).rejects.toMatchObject({ code: 'LEAF_PERSONAL_CONTACTS_INVALID_INPUT' });
    expect(pool.connect).not.toHaveBeenCalled();
  });
});

import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { CommunityContactsSnapshot } from 'librechat-data-provider';
import type { WhatsAppOwner } from '../whatsapp/types';
import { FoundationError } from '../foundation/types';
import { CommunityContactsArchive } from './archive';
import { parseCommunityContacts } from './community';

/** Synthetic source fixtures; all persistence assertions require the real isolated database. */
function snapshot(groupId = '764', count = 1): CommunityContactsSnapshot {
  return parseCommunityContacts(
    {
      sourceTool: 'get_users_by_group',
      groupId,
      sourceReadAt: '2026-10-08T01:02:03.456Z',
      completeness: 'bounded_source_response',
      limit: 200,
      content: [
        JSON.stringify(
          Array.from({ length: count }, (_, index) => ({
            id_user: index + 1,
            legalname: ' Synthetic community person ',
            email: 'person@example.test',
            phonenumber: null,
            roles: [{ id_role: 3, role_name: ' Synthetic role ' }],
          })),
        ),
      ],
    },
    groupId,
  );
}

const describePostgres = process.env.LEAF_CONTACTS_PG_TEST === '1' ? describe : describe.skip;

describePostgres('Community snapshot archive in explicitly isolated PostgreSQL', () => {
  let pool: Pool;
  let archive: CommunityContactsArchive;
  let owner: WhatsAppOwner;
  let verified = false;
  const authorize = async (client: PoolClient): Promise<void> => {
    const result = await client.query<{ transaction: string }>(
      'SELECT txid_current()::text AS transaction',
    );
    if (!/^\d+$/.test(result.rows[0].transaction)) throw new Error('TEST_TRANSACTION_MISSING');
  };

  beforeAll(async () => {
    pool = new Pool({
      host: '127.0.0.1',
      port: 55439,
      database: 'leaf_foundation_test',
      user: 'leaf_test',
      password: 'isolated_local_test_only',
      connectionTimeoutMillis: 1500,
      max: 4,
    });
    const result = await pool.query<{ database: string; role: string }>(
      'SELECT current_database() AS database,current_user AS role',
    );
    if (
      result.rows.length !== 1 ||
      result.rows[0].database !== 'leaf_foundation_test' ||
      result.rows[0].role !== 'leaf_test'
    ) {
      throw new Error('CONTACTS_TEST_REQUIRES_ISOLATED_DATABASE');
    }
    verified = true;
    archive = new CommunityContactsArchive(pool);
    await archive.bootstrap();
  });

  beforeEach(() => {
    if (!verified) throw new Error('CONTACTS_TEST_DATABASE_NOT_VERIFIED');
    owner = { tenantId: `contacts-archive-test-${randomUUID()}`, riverUserId: 'synthetic-owner' };
  });

  afterEach(async () => {
    if (!verified || !owner) return;
    await pool.query(
      'DELETE FROM leaf_contacts.leaf_contact_community_snapshots WHERE tenant_id=$1',
      [owner.tenantId],
    );
    const result = await pool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM leaf_contacts.leaf_contact_community_snapshots WHERE tenant_id=$1',
      [owner.tenantId],
    );
    if (result.rows[0].count !== '0') throw new Error('CONTACTS_TEST_ARCHIVE_CLEANUP_FAILED');
  });

  afterAll(async () => {
    if (pool) await pool.end();
  });

  async function count(): Promise<string> {
    const result = await pool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM leaf_contacts.leaf_contact_community_snapshots WHERE tenant_id=$1',
      [owner.tenantId],
    );
    return result.rows[0].count;
  }

  test('bootstrap is repeatable and retains all bounded provenance in JSONB', async () => {
    const input = snapshot();
    await expect(archive.read(owner, '764', authorize)).rejects.toThrow(
      'CONTACTS_COMMUNITY_NOT_FOUND',
    );
    await expect(archive.save(owner, input, authorize)).resolves.toEqual(input);
    await archive.bootstrap();
    await expect(archive.read(owner, '764', authorize)).resolves.toEqual(input);
    const result = await pool.query<{ kind: string; snapshot: CommunityContactsSnapshot }>(
      'SELECT pg_typeof(snapshot)::text AS kind,snapshot FROM leaf_contacts.leaf_contact_community_snapshots WHERE tenant_id=$1',
      [owner.tenantId],
    );
    expect(result.rows).toEqual([{ kind: 'jsonb', snapshot: input }]);
  });

  test('isolates tenant, native owner and group without identity merging', async () => {
    await archive.save(owner, snapshot(), authorize);
    for (const other of [
      { ...owner, tenantId: `${owner.tenantId}-other` },
      { ...owner, riverUserId: 'other-owner' },
    ]) {
      await expect(archive.read(other, '764', authorize)).rejects.toThrow(
        'CONTACTS_COMMUNITY_NOT_FOUND',
      );
    }
    await expect(archive.read(owner, '765', authorize)).rejects.toThrow(
      'CONTACTS_COMMUNITY_NOT_FOUND',
    );
    await archive.save({ ...owner, riverUserId: 'other-owner' }, snapshot(), authorize);
    await archive.save(owner, snapshot('765'), authorize);
    expect(await count()).toBe('3');
  });

  test.each([101, 200])(
    'persists all %i rows, including same-name source identities',
    async (size) => {
      await archive.save(owner, snapshot('764', size), authorize);
      const result = await archive.read(owner, '764', authorize);
      expect(result?.items).toHaveLength(size);
      expect(result?.items[size - 1].leafUserId).toBe(String(size));
    },
  );

  test('empty source response replaces, rather than reusing, prior contacts', async () => {
    await archive.save(owner, snapshot(), authorize);
    const empty = { ...snapshot('764', 0), sourceReadAt: '2026-10-08T02:02:03.456Z' };
    await archive.save(owner, empty, authorize);
    await expect(archive.read(owner, '764', authorize)).resolves.toEqual(empty);
    expect(await count()).toBe('1');
  });

  test('older source response cannot overwrite a newer persisted snapshot', async () => {
    const input = snapshot();
    await archive.save(owner, input, authorize);
    await expect(
      archive.save(owner, { ...input, sourceReadAt: '2026-10-07T01:02:03.456Z' }, authorize),
    ).rejects.toThrow('CONTACTS_ARCHIVE_STALE_SNAPSHOT');
    await expect(archive.read(owner, '764', authorize)).resolves.toEqual(input);
  });

  test('authorization runs on the same transaction before write and before commit', async () => {
    let checks = 0;
    let transaction: string | undefined;
    await archive.save(owner, snapshot(), async (client) => {
      const result = await client.query<{ transaction: string; count: string }>(
        'SELECT txid_current()::text AS transaction,(SELECT count(*)::text FROM leaf_contacts.leaf_contact_community_snapshots WHERE tenant_id=$1) AS count',
        [owner.tenantId],
      );
      expect(result.rows[0].count).toBe(String(checks));
      if (transaction !== undefined) expect(result.rows[0].transaction).toBe(transaction);
      transaction = result.rows[0].transaction;
      checks++;
    });
    expect(checks).toBe(2);
  });

  test.each([1, 2])('denied authorization check %i rolls back writes', async (deniedCheck) => {
    let checks = 0;
    await expect(
      archive.save(owner, snapshot(), async () => {
        if (++checks === deniedCheck) throw new FoundationError('SESSION_INVALID');
      }),
    ).rejects.toThrow('SESSION_INVALID');
    expect(checks).toBe(deniedCheck);
    expect(await count()).toBe('0');
  });

  test.each([1, 2])(
    'denied authorization check %i prevents returning saved data',
    async (deniedCheck) => {
      await archive.save(owner, snapshot(), authorize);
      let checks = 0;
      await expect(
        archive.read(owner, '764', async () => {
          if (++checks === deniedCheck) throw new FoundationError('SESSION_INVALID');
        }),
      ).rejects.toThrow('SESSION_INVALID');
      expect(checks).toBe(deniedCheck);
    },
  );

  test.each(['sourceTool', 'groupId', 'sourceReadAt', 'sourceLimit', 'coverage', 'items'])(
    'missing or null %s rejects without writing',
    async (field) => {
      for (const value of [undefined, null]) {
        const invalid: CommunityContactsSnapshot = JSON.parse(
          JSON.stringify({ ...snapshot(), [field]: value }),
        );
        await expect(archive.save(owner, invalid, authorize)).rejects.toBeInstanceOf(
          FoundationError,
        );
      }
      expect(await count()).toBe('0');
    },
  );

  test.each([
    { sourceTool: 'find_users' },
    { sourceLimit: 201 },
    { coverage: 'complete' },
    { sourceReadAt: '2026-10-08T01:02:03Z' },
    { extra: 'unverified' },
    { items: [{ ...snapshot().items[0], source: 'google' }] },
    { items: [{ ...snapshot().items[0], groupId: '765' }] },
    { items: [{ ...snapshot().items[0], leafUserId: '01' }] },
    { items: [{ ...snapshot().items[0], phone: '' }] },
    { items: [snapshot().items[0], snapshot().items[0]] },
    { items: [{ ...snapshot().items[0], roles: [{ roleId: '3', name: ' ' }] }] },
    {
      items: [
        {
          ...snapshot().items[0],
          roles: [snapshot().items[0].roles[0], snapshot().items[0].roles[0]],
        },
      ],
    },
  ])('rejects unsupported or lossy descriptor %j', async (change) => {
    const invalid: CommunityContactsSnapshot = JSON.parse(
      JSON.stringify({ ...snapshot(), ...change }),
    );
    await expect(archive.save(owner, invalid, authorize)).rejects.toBeInstanceOf(FoundationError);
    expect(await count()).toBe('0');
  });

  test('invalid refresh cannot return the old snapshot as successful save', async () => {
    await archive.save(owner, snapshot(), authorize);
    const invalid: CommunityContactsSnapshot = JSON.parse(
      JSON.stringify({ ...snapshot(), sourceLimit: null }),
    );
    await expect(archive.save(owner, invalid, authorize)).rejects.toThrow(
      'CONTACTS_ARCHIVE_SNAPSHOT_INVALID',
    );
    expect(await count()).toBe('1');
  });

  test('corrupted persisted descriptors fail closed on read', async () => {
    await archive.save(owner, snapshot(), authorize);
    await pool.query(
      `UPDATE leaf_contacts.leaf_contact_community_snapshots
      SET snapshot=jsonb_set(snapshot,'{items,0,leafUserId}','"01"'::jsonb) WHERE tenant_id=$1`,
      [owner.tenantId],
    );
    await expect(archive.read(owner, '764', authorize)).rejects.toThrow(
      'CONTACTS_ARCHIVE_SNAPSHOT_INVALID',
    );
  });

  test('concurrent saves retain one scoped row', async () => {
    await Promise.all(Array.from({ length: 4 }, () => archive.save(owner, snapshot(), authorize)));
    expect(await count()).toBe('1');
  });

  test.each(['tenantId', 'riverUserId'])('rejects invalid native owner %s', async (field) => {
    for (const value of [undefined, null, '', ' ', ' padded', 'nul\0', 'x'.repeat(257)]) {
      const invalid: WhatsAppOwner = JSON.parse(JSON.stringify({ ...owner, [field]: value }));
      await expect(archive.save(invalid, snapshot(), authorize)).rejects.toThrow(
        'CONTACTS_INVALID_OWNER',
      );
      await expect(archive.read(invalid, '764', authorize)).rejects.toThrow(
        'CONTACTS_INVALID_OWNER',
      );
    }
    expect(await count()).toBe('0');
  });

  test('accepts structural AuthContext owners without persisting extra request fields', async () => {
    const context = { ...owner, requestId: 'synthetic-request', accountId: 'unrelated-account' };
    await archive.save(context, snapshot(), authorize);
    await expect(archive.read(context, '764', authorize)).resolves.toEqual(snapshot());
  });

  test('requires an authorization callback on both read and write', async () => {
    const missing: (client: PoolClient) => Promise<void> = JSON.parse('null');
    await expect(archive.save(owner, snapshot(), missing)).rejects.toThrow(
      'CONTACTS_AUTHORIZATION_REQUIRED',
    );
    await expect(archive.read(owner, '764', missing)).rejects.toThrow(
      'CONTACTS_AUTHORIZATION_REQUIRED',
    );
    expect(await count()).toBe('0');
  });

  test('rejects invalid group IDs and source payload beyond the parser byte bound', async () => {
    for (const groupId of ['', '01', '0', '764 ', '9007199254740992']) {
      await expect(archive.read(owner, groupId, authorize)).rejects.toThrow(
        'CONTACTS_GROUP_INVALID',
      );
    }
    const input = snapshot();
    input.items[0].legalName = 'x'.repeat(512 * 1024);
    await expect(archive.save(owner, input, authorize)).rejects.toThrow('CONTACTS_SOURCE_INVALID');
    expect(await count()).toBe('0');
  });
});

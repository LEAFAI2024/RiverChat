import type { AuthContext, SqlConnection, SqlPool, SqlValue, VerifiedIdentity } from './types';
import type { AccessClient } from './client';
import { LeafFoundation } from './service';

describe('LeafFoundation project synchronization', () => {
  test('binds observed Projects with exactly the values used by the INSERT query', async () => {
    const context: AuthContext = {
      tenantId: 'tenant-a',
      riverUserId: 'river-user-a',
      leafUserId: 'leaf-user-a',
      sessionId: 'session-a',
    };
    const identity: VerifiedIdentity = {
      leafUserId: context.leafUserId,
      email: 'teow@example.test',
      name: 'Teow',
      memberships: [{ groupId: 'project-a', name: 'Project A', roles: ['ROLE_MANAGER'] }],
    };
    const now = new Date('2026-10-24T00:00:00.000Z');
    const calls: Array<{ sql: string; values?: SqlValue[] }> = [];
    const connection: SqlConnection = {
      async query<Row extends object = object>(sql: string, values?: SqlValue[]) {
        calls.push({ sql, values });
        const rows = sql.includes('INSERT INTO leaf_foundation.identities AS current_identity')
          ? [{ leaf_user_id: context.leafUserId }]
          : [];
        return { rows: rows as Row[], rowCount: rows.length };
      },
      release: jest.fn(),
    };
    const pool: SqlPool = { connect: async () => connection };
    const foundation = new LeafFoundation({
      pool,
      accessClient: { getUserAccess: jest.fn() } as AccessClient,
      now: () => now,
    });

    await foundation.bindSession(context, identity, new Date('2026-10-25T00:00:00.000Z'));

    const projectInsert = calls.find(({ sql }) =>
      sql.includes('INSERT INTO leaf_foundation.projects'),
    );
    expect(projectInsert?.values).toEqual([context.tenantId, ['project-a'], ['Project A'], now]);
  });
});

describe('LeafFoundation project directory authorization', () => {
  const identity = {
    tenant_id: 'tenant-a',
    river_user_id: '000000000000000000000001',
    leaf_user_id: 'leaf-a',
  };

  function setup(
    input: {
      access?: unknown | Error;
      identities?: (typeof identity)[];
      accessCalls?: jest.Mock;
    } = {},
  ) {
    let lookupCount = 0;
    const query = jest.fn(
      async <Row extends object = object>(sql: string, _values?: SqlValue[]) => {
        const rows = sql.includes('FROM leaf_foundation.identities')
          ? (input.identities ?? [identity])
          : [];
        if (sql.includes('FROM leaf_foundation.identities')) lookupCount++;
        return { rows: rows as Row[], rowCount: rows.length };
      },
    );
    const connection: SqlConnection = {
      async query<Row extends object = object>(sql: string, values?: SqlValue[]) {
        const result = await query(sql, values);
        return { ...result, rows: result.rows as Row[] };
      },
      release: jest.fn(),
    };
    const pool: SqlPool = { connect: async () => connection };
    const getUserAccess =
      input.accessCalls ??
      jest.fn(async () => {
        if (input.access instanceof Error) throw input.access;
        return (
          input.access ?? {
            user_id: 'leaf-a',
            group_id: '764',
            packages: [
              {
                package_id: 1,
                package_code: 'PACKAGE',
                package_name: 'Package',
                roles: [{ id: 1, role_code: 'ROLE', role_name: 'Role' }],
                modules: [],
              },
            ],
          }
        );
      });
    const foundation = new LeafFoundation({
      pool,
      accessClient: { getUserAccess } as AccessClient,
    });
    return { foundation, query, getUserAccess, getLookupCount: () => lookupCount };
  }

  it('applies name/email search before keyset paging the verified tenant identity source', async () => {
    const calls: Array<{ sql: string; values?: SqlValue[] }> = [];
    const connection: SqlConnection = {
      async query<Row extends object = object>(sql: string, values?: SqlValue[]) {
        calls.push({ sql, values });
        return { rows: [] as Row[], rowCount: 0 };
      },
      release: jest.fn(),
    };
    const foundation = new LeafFoundation({
      pool: {
        connect: async () => connection,
      },
      accessClient: { getUserAccess: jest.fn() } as unknown as AccessClient,
    });

    await expect(
      foundation.listProjectIdentityCandidates({
        tenantId: 'tenant-a',
        afterRiverUserId: identity.river_user_id,
        limit: 20,
        search: 'elaine@example.test',
      }),
    ).resolves.toMatchObject({ coverage: 'complete', items: [], hasMore: false });

    const sourceQuery = calls.find(({ sql }) => sql.includes('FROM leaf_foundation.identities i'));
    expect(sourceQuery?.sql).toContain('position($4::text in lower(coalesce(i.name');
    expect(sourceQuery?.values).toEqual([
      'tenant-a',
      identity.river_user_id,
      21,
      'elaine@example.test',
    ]);
  });

  it('checks exact source binding before and after live project access', async () => {
    const { foundation, getUserAccess, getLookupCount } = setup();

    await expect(
      foundation.verifyDirectoryProjectAccess({
        tenantId: 'tenant-a',
        riverUserId: identity.river_user_id,
        leafUserId: 'leaf-a',
        groupId: '764',
        requireIdentity: true,
      }),
    ).resolves.toBe(true);
    expect(getUserAccess).toHaveBeenCalledWith('leaf-a', '764');
    expect(getLookupCount()).toBe(2);
  });

  it('treats a valid AccessRight no-membership response as absent, but propagates service failures', async () => {
    const denied = setup({
      access: { user_id: 'leaf-a', group_id: '764', packages: [] },
    });
    await expect(
      denied.foundation.verifyDirectoryProjectAccess({
        tenantId: 'tenant-a',
        riverUserId: identity.river_user_id,
        leafUserId: 'leaf-a',
        groupId: '764',
        requireIdentity: true,
      }),
    ).resolves.toBe(false);
    expect(denied.getLookupCount()).toBe(2);

    const failed = setup({ access: new Error('AccessRight unavailable') });
    await expect(
      failed.foundation.verifyDirectoryProjectAccess({
        tenantId: 'tenant-a',
        riverUserId: identity.river_user_id,
        leafUserId: 'leaf-a',
        groupId: '764',
        requireIdentity: true,
      }),
    ).rejects.toThrow('AccessRight unavailable');
    expect(failed.getLookupCount()).toBe(1);
  });

  it('rejects a tenant collision before AccessRight can authorize the wrong source identity', async () => {
    const accessCalls = jest.fn();
    const { foundation } = setup({
      identities: [
        identity,
        {
          tenant_id: 'tenant-b',
          river_user_id: identity.river_user_id,
          leaf_user_id: 'leaf-a',
        },
      ],
      accessCalls,
    });

    await expect(
      foundation.verifyDirectoryProjectAccess({
        tenantId: 'tenant-a',
        riverUserId: identity.river_user_id,
        leafUserId: 'leaf-a',
        groupId: '764',
        requireIdentity: true,
      }),
    ).rejects.toMatchObject({ code: 'AMBIGUOUS_IDENTITY' });
    expect(accessCalls).not.toHaveBeenCalled();
  });

  it('distinguishes a missing exact identity binding from a valid project-membership absence', async () => {
    const accessCalls = jest.fn();
    const { foundation } = setup({ identities: [], accessCalls });

    await expect(
      foundation.verifyDirectoryProjectAccess({
        tenantId: 'tenant-a',
        riverUserId: identity.river_user_id,
        leafUserId: 'leaf-a',
        groupId: '764',
        requireIdentity: true,
      }),
    ).rejects.toMatchObject({ code: 'CONTACTS_IDENTITY_MISSING' });
    expect(accessCalls).not.toHaveBeenCalled();
  });

  it('does not allow an identity binding to change during the AccessRight check', async () => {
    let lookupCount = 0;
    const query = jest.fn(async <Row extends object = object>(sql: string) => {
      if (!sql.includes('FROM leaf_foundation.identities'))
        return { rows: [] as Row[], rowCount: 0 };
      lookupCount++;
      const rows = lookupCount === 1 ? [identity] : [];
      return { rows: rows as Row[], rowCount: rows.length };
    });
    const connection: SqlConnection = {
      async query<Row extends object = object>(sql: string) {
        const result = await query(sql);
        return { ...result, rows: result.rows as Row[] };
      },
      release: jest.fn(),
    };
    const foundation = new LeafFoundation({
      pool: { connect: async () => connection },
      accessClient: {
        getUserAccess: jest.fn(async () => ({
          user_id: 'leaf-a',
          group_id: '764',
          packages: [
            {
              package_id: 1,
              package_code: 'PACKAGE',
              package_name: 'Package',
              roles: [{ id: 1, role_code: 'ROLE', role_name: 'Role' }],
              modules: [],
            },
          ],
        })),
      } as unknown as AccessClient,
    });

    await expect(
      foundation.verifyDirectoryProjectAccess({
        tenantId: 'tenant-a',
        riverUserId: identity.river_user_id,
        leafUserId: 'leaf-a',
        groupId: '764',
        requireIdentity: true,
      }),
    ).rejects.toMatchObject({ code: 'IDENTITY_CHANGED' });
  });
});

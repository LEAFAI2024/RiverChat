import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { LeafWorkCategoryCatalogStore } from '@librechat/data-schemas';
import type { AccessPayload } from '../foundation/permissions';
import { getIsolatedPostgresTestDatabaseURL } from '../login/postgres-test-guard';
import { LeafFoundation } from '../foundation/service';
import { FoundationError } from '../foundation/types';
import { LeafWorkCategoryCatalog } from './catalog';

const databaseUrl = getIsolatedPostgresTestDatabaseURL(
  process.env.LEAF_WORK_CATEGORY_PG_DATABASE_URL,
  '55440',
);
const enabled = process.env.LEAF_WORK_CATEGORY_PG_TEST === '1';
if (enabled && !databaseUrl) throw new Error('CATEGORY_TEST_REQUIRES_ISOLATED_POSTGRES_URL');
const integration = enabled ? describe : describe.skip;

integration('PMS Work Order category catalog with isolated PostgreSQL', () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 4 });
  const tenantId = `category-test-${randomUUID()}`;
  const otherTenantId = `${tenantId}-other`;
  const context = {
    tenantId,
    riverUserId: `river-${randomUUID()}`,
    leafUserId: `leaf-${randomUUID()}`,
    sessionId: randomUUID(),
  };
  const groups = [
    { groupId: '764', name: 'Hillcrest', roles: ['ROLE_MANAGER'] },
    { groupId: '765', name: 'Other Group', roles: ['ROLE_MANAGER'] },
  ];
  const categoryPermission = {
    moduleCode: 'MODULE__PMS',
    featureCode: 'FEATURE__PMS__MANAGE_WORK_ORDER__WORK_ORDER_CATEGORY',
    capability: 'read' as const,
  };
  const store = new LeafWorkCategoryCatalogStore(pool);
  const catalog = new LeafWorkCategoryCatalog(store, tenantId);
  let initialized = false;

  const accessPayload = (groupId: string): AccessPayload => ({
    user_id: context.leafUserId,
    group_id: groupId,
    packages: [
      {
        package_id: 1,
        package_code: 'PKG_PMS',
        package_name: 'PMS',
        roles: [{ id: 1, role_code: 'ROLE_MANAGER', role_name: 'Manager' }],
        modules:
          groupId === '765'
            ? [
                {
                  id: 1,
                  code: 'MODULE__PMS',
                  name: 'PMS',
                  actions: { disabled: ['all'] },
                  submodules: [],
                },
              ]
            : [],
      },
    ],
  });
  const foundation = new LeafFoundation({
    pool,
    accessClient: { getUserAccess: async (_userId, groupId) => accessPayload(groupId) },
  });

  function sourceSnapshot(
    groupId: string,
    name: string,
    revision: number,
    observedAt = new Date().toISOString(),
  ) {
    return {
      sourceTool: 'get_main_category',
      groupId,
      observedAt,
      result: {
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify([
              {
                id_main_category: Number(groupId),
                id_group: Number(groupId),
                category_name: name,
                is_obsolete: 0,
                revision_number: revision,
                subcategories: [
                  {
                    id_sub_category: Number(groupId) + 1000,
                    id_main_category: Number(groupId),
                    id_group: Number(groupId),
                    category_name: `${name} repair`,
                    is_obsolete: 0,
                    revision_number: revision,
                    baseline_rui: 'R2',
                  },
                  {
                    id_sub_category: Number(groupId) + 2000,
                    id_main_category: Number(groupId),
                    id_group: Number(groupId),
                    category_name: `${name} retired`,
                    is_obsolete: 1,
                    revision_number: revision,
                  },
                ],
              },
            ]),
          },
        ],
      },
    };
  }

  function sourceSnapshotWithManyMatches(groupId: string, count: number) {
    return {
      sourceTool: 'get_main_category',
      groupId,
      observedAt: new Date().toISOString(),
      result: {
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify([
              {
                id_main_category: Number(groupId),
                id_group: Number(groupId),
                category_name: 'Hillcrest facility main',
                is_obsolete: 0,
                revision_number: 1,
                subcategories: Array.from({ length: count }, (_, index) => ({
                  id_sub_category: Number(groupId) * 1000 + index + 1,
                  id_main_category: Number(groupId),
                  id_group: Number(groupId),
                  category_name: `Hillcrest plumbing ${String(index + 1).padStart(3, '0')}`,
                  is_obsolete: 0,
                  revision_number: 1,
                })),
              },
            ]),
          },
        ],
      },
    };
  }

  beforeAll(async () => {
    const database = await pool.query<{ name: string }>('SELECT current_database() AS name');
    if (database.rows[0]?.name !== 'leaf_foundation_test')
      throw new Error('CATEGORY_TEST_REFUSES_NON_ISOLATED_POSTGRES');
    await foundation.bootstrap();
    await store.bootstrap();
    initialized = true;
    await foundation.bindSession(
      context,
      {
        leafUserId: context.leafUserId,
        email: 'category@example.test',
        name: '',
        memberships: groups,
      },
      new Date(Date.now() + 60 * 60 * 1000),
    );
    const refreshed = await foundation.refresh(context, 'login', { requestId: randomUUID() });
    if (!refreshed.success) throw new Error('CATEGORY_TEST_ACCESS_REFRESH_FAILED');
  });

  afterAll(async () => {
    if (initialized) {
      for (const table of ['work_category_catalog_state', 'work_category_snapshots'])
        await pool.query(`DELETE FROM leaf_foundation.${table} WHERE tenant_id IN ($1,$2)`, [
          tenantId,
          otherTenantId,
        ]);
      for (const table of [
        'audits',
        'jobs',
        'rooms',
        'scopes',
        'snapshots',
        'memberships',
        'projects',
        'sessions',
        'identities',
      ])
        await pool.query(`DELETE FROM leaf_foundation.${table} WHERE tenant_id=$1`, [tenantId]);
    }
    await pool.end();
  });

  test('isolates Tenant and Group snapshots, preserves revisions, and excludes obsolete entries', async () => {
    const hillcrest = await catalog.search({ groupId: '764', query: 'Hillcrest' }, async () =>
      sourceSnapshot('764', 'Hillcrest', 1),
    );
    const secondGroup = await catalog.search({ groupId: '765', query: 'Other Group' }, async () =>
      sourceSnapshot('765', 'Other Group', 1),
    );
    const otherTenant = new LeafWorkCategoryCatalog(store, otherTenantId);
    const isolatedTenant = await otherTenant.search(
      { groupId: '764', query: 'Private Tenant' },
      async () => sourceSnapshot('764', 'Private Tenant', 1),
    );

    expect(hillcrest.categories.map(({ name }) => name)).toEqual(['Hillcrest', 'Hillcrest repair']);
    expect(hillcrest.source.apiRevisions).toEqual([1]);
    expect(secondGroup.categories.map(({ name }) => name)).toEqual([
      'Other Group',
      'Other Group repair',
    ]);
    expect(isolatedTenant.categories.map(({ name }) => name)).toEqual([
      'Private Tenant',
      'Private Tenant repair',
    ]);
    expect(
      await store
        .search(tenantId, '765', 'Hillcrest', { limit: 100 })
        .then(({ records }) => records),
    ).toHaveLength(0);
    expect(
      await store
        .search(`${tenantId}-other`, '764', 'Hillcrest', { limit: 100 })
        .then(({ records }) => records),
    ).toHaveLength(0);
  });

  test('lists all categories over multiple snapshot-bound pages', async () => {
    const count = 75;
    const first = await catalog.search({ groupId: '766', pageSize: 30 }, async () =>
      sourceSnapshotWithManyMatches('766', count),
    );
    expect(first.categories).toHaveLength(30);
    expect(first.nextCursor).toBeTruthy();
    const second = await catalog.search(
      { groupId: '766', pageSize: 30, cursor: first.nextCursor },
      async () => sourceSnapshotWithManyMatches('766', count),
    );
    expect(second.categories).toHaveLength(30);
    expect(second.nextCursor).toBeTruthy();
    const third = await catalog.search(
      { groupId: '766', pageSize: 30, cursor: second.nextCursor },
      async () => sourceSnapshotWithManyMatches('766', count),
    );

    expect(third.categories).toHaveLength(16);
    expect(third.nextCursor).toBeUndefined();
    const allCategories = [...first.categories, ...second.categories, ...third.categories];
    expect(new Set(allCategories.map(({ id }) => id)).size).toBe(count + 1);
    expect(allCategories.map(({ name }) => name)).toContain('Hillcrest plumbing 075');
  });

  test('rejects a continuation cursor when the source snapshot changes', async () => {
    const first = await catalog.search({ groupId: '767', pageSize: 1 }, async () =>
      sourceSnapshotWithManyMatches('767', 3),
    );
    await pool.query(
      `UPDATE leaf_foundation.work_category_catalog_state SET last_sync_at=clock_timestamp()-interval '25 hours'
       WHERE tenant_id=$1 AND group_id='767'`,
      [tenantId],
    );
    await expect(
      catalog.search({ groupId: '767', pageSize: 1, cursor: first.nextCursor }, async () => ({
        ...sourceSnapshotWithManyMatches('767', 3),
        result: {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify([
                {
                  id_main_category: 767,
                  id_group: 767,
                  category_name: 'Changed source',
                  is_obsolete: 0,
                  revision_number: 2,
                  subcategories: [],
                },
              ]),
            },
          ],
        },
      })),
    ).rejects.toMatchObject({ code: 'WORK_CATEGORY_CURSOR_STALE' });
  });

  test('refreshes changed source revisions, serves marked stale data on refresh failure, and denies blocked Group', async () => {
    await catalog.search({ groupId: '764', query: 'Hillcrest' }, async () =>
      sourceSnapshot('764', 'Hillcrest', 1),
    );
    await pool.query(
      `UPDATE leaf_foundation.work_category_catalog_state SET last_sync_at=clock_timestamp()-interval '25 hours'
       WHERE tenant_id=$1 AND group_id='764'`,
      [tenantId],
    );
    const revised = await catalog.search({ groupId: '764', query: 'Hillcrest' }, async () =>
      sourceSnapshot('764', 'Hillcrest', 2),
    );
    expect(revised.source.apiRevisions).toEqual([2]);
    expect(revised.source.status).toBe('fresh');
    const versions = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM leaf_foundation.work_category_snapshots
       WHERE tenant_id=$1 AND group_id='764'`,
      [tenantId],
    );
    expect(versions.rows[0]?.count).toBe('2');

    await pool.query(
      `UPDATE leaf_foundation.work_category_catalog_state SET last_sync_at=clock_timestamp()-interval '25 hours'
       WHERE tenant_id=$1 AND group_id='764'`,
      [tenantId],
    );
    const sameSnapshot = await catalog.search({ groupId: '764', query: 'Hillcrest' }, async () =>
      sourceSnapshot(
        '764',
        'Hillcrest',
        2,
        new Date(Date.parse(revised.source.readAt) + 1000).toISOString(),
      ),
    );
    expect(new Date(sameSnapshot.source.readAt).getTime()).toBeGreaterThan(
      new Date(revised.source.readAt).getTime(),
    );
    const snapshotReadAt = await pool.query<{ source_read_at: Date }>(
      `SELECT source_read_at FROM leaf_foundation.work_category_snapshots
       WHERE tenant_id=$1 AND group_id='764' AND source_sha256=$2`,
      [tenantId, sameSnapshot.source.sha256],
    );
    expect(snapshotReadAt.rows[0]?.source_read_at.toISOString()).toBe(sameSnapshot.source.readAt);

    await pool.query(
      `UPDATE leaf_foundation.work_category_catalog_state SET last_sync_at=clock_timestamp()-interval '25 hours'
       WHERE tenant_id=$1 AND group_id='764'`,
      [tenantId],
    );
    const stale = await catalog.search({ groupId: '764', query: 'Hillcrest' }, async () => {
      throw new FoundationError('MCP_TRANSPORT_FAILED');
    });
    expect(stale.source.status).toBe('stale');
    expect(stale.source.refreshErrorCode).toBe('MCP_TRANSPORT_FAILED');
    expect(stale.source.apiRevisions).toEqual([2]);

    await expect(
      catalog.search({ groupId: '764', query: 'Hillcrest' }, async () => {
        throw new FoundationError('SESSION_INVALID');
      }),
    ).rejects.toMatchObject({ code: 'SESSION_INVALID' });
    await expect(
      catalog.search({ groupId: '764', query: 'Hillcrest' }, async () => {
        throw new FoundationError('PERMISSION_DENIED');
      }),
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });

    const causedSessionError = new Error('refresh callback failed during identity revalidation');
    Object.defineProperty(causedSessionError, 'cause', {
      value: new FoundationError('SESSION_INVALID'),
    });
    await expect(
      catalog.search({ groupId: '764', query: 'Hillcrest' }, async () => {
        throw causedSessionError;
      }),
    ).rejects.toMatchObject({ code: 'CATEGORY_CATALOG_REFRESH_FAILED' });

    await expect(
      catalog.search({ groupId: '764', query: 'Hillcrest' }, async () => {
        throw { name: 'WrappedFailure', cause: new FoundationError('SESSION_INVALID') };
      }),
    ).rejects.toMatchObject({ code: 'CATEGORY_CATALOG_REFRESH_FAILED' });

    await expect(
      catalog.search({ groupId: '764', query: 'Hillcrest' }, async () => {
        throw new FoundationError('NEW_UNCLASSIFIED_FOUNDATION_CODE');
      }),
    ).rejects.toMatchObject({ code: 'NEW_UNCLASSIFIED_FOUNDATION_CODE' });

    await expect(
      catalog.search({ groupId: '764', query: 'Hillcrest' }, async () => {
        throw new Error('unclassified source callback failure');
      }),
    ).rejects.toMatchObject({ code: 'CATEGORY_CATALOG_REFRESH_FAILED' });

    await expect(
      catalog.search({ groupId: '764', query: 'Hillcrest' }, async () => {
        throw {
          name: 'WrappedTransportFailure',
          cause: new FoundationError('MCP_TRANSPORT_FAILED'),
        };
      }),
    ).rejects.toMatchObject({ code: 'CATEGORY_CATALOG_REFRESH_FAILED' });

    await expect(
      foundation.createScope(context, {
        type: 'single',
        groupIds: ['764'],
        permission: categoryPermission,
      }),
    ).resolves.toMatchObject({ groupIds: ['764'] });

    await expect(
      foundation.createScope(context, {
        type: 'single',
        groupIds: ['765'],
        permission: categoryPermission,
      }),
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  });

  test('fails closed when PostgreSQL snapshot save or post-save reread fails with stale data present', async () => {
    await catalog.search({ groupId: '764', query: 'Hillcrest' }, async () =>
      sourceSnapshot('764', 'Hillcrest', 1),
    );
    await pool.query(
      `UPDATE leaf_foundation.work_category_catalog_state SET last_sync_at=clock_timestamp()-interval '25 hours'
       WHERE tenant_id=$1 AND group_id='764'`,
      [tenantId],
    );

    const saveFailure = jest
      .spyOn(store, 'saveSnapshot')
      .mockRejectedValue(new Error('synthetic PostgreSQL save failure'));
    await expect(
      catalog.search({ groupId: '764', query: 'Hillcrest' }, async () =>
        sourceSnapshot('764', 'Hillcrest', 2),
      ),
    ).rejects.toThrow('synthetic PostgreSQL save failure');
    saveFailure.mockRestore();

    await pool.query(
      `UPDATE leaf_foundation.work_category_catalog_state SET last_sync_at=clock_timestamp()-interval '25 hours'
       WHERE tenant_id=$1 AND group_id='764'`,
      [tenantId],
    );
    const getState = store.getState.bind(store);
    const rereadFailure = jest
      .spyOn(store, 'getState')
      .mockImplementationOnce((...args) => getState(...args))
      .mockRejectedValueOnce(new Error('synthetic PostgreSQL reread failure'));
    await expect(
      catalog.search({ groupId: '764', query: 'Hillcrest' }, async () =>
        sourceSnapshot('764', 'Hillcrest', 3),
      ),
    ).rejects.toThrow('synthetic PostgreSQL reread failure');
    rereadFailure.mockRestore();
  });
});

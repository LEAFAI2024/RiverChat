import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import type { NativeScopeIdentity, NativeScopePrincipal } from './nativeScope';
import { getIsolatedPostgresTestDatabaseURL } from '../login/postgres-test-guard';
import { LeafNativeScopeStore } from './nativeScope';
import { LeafFoundation } from './service';
import { accessFixture } from './fixtures';

const enabled = process.env.LEAF_FOUNDATION_PG_TEST === '1';
const databaseUrl = getIsolatedPostgresTestDatabaseURL(process.env.LEAF_TEST_DATABASE_URL);
if (enabled && !databaseUrl) throw new Error('LEAF_TEST_DATABASE_URL_REQUIRED');
const integration = enabled ? describe : describe.skip;

integration('durable Foundation native namespace scopes', () => {
  const pool = new Pool({
    connectionString: databaseUrl,
    max: 4,
  });
  const businessTenantId = `native-business-${randomUUID()}`;
  const identityTenantId = `native-identity-${randomUUID()}`;
  const generatedIdentityTenantIds = new Set([identityTenantId]);
  const nativeUserId = randomUUID().replaceAll('-', '').slice(0, 24);
  const riverUserId = nativeUserId;
  const leafUserId = `leaf-${randomUUID()}`;
  const createdAt = '2026-11-30T00:00:00.000Z';
  const identity: NativeScopeIdentity = { identityTenantId, riverUserId, leafUserId };
  const basePrincipal: NativeScopePrincipal = {
    businessTenantId,
    nativeUserId,
    provider: 'leaf',
    idOnTheSource: leafUserId,
    createdAt,
    tenantId: identityTenantId,
  };
  const store = new LeafNativeScopeStore(pool);
  const reviewedStore = new LeafNativeScopeStore(pool, {
    authorizeLegacyImport: async () => true,
  });
  const foundation = new LeafFoundation({
    pool,
    accessClient: { getUserAccess: async (userId, groupId) => accessFixture(userId, groupId) },
  });

  async function addLoginBinding(): Promise<void> {
    await pool.query(
      `INSERT INTO leaf_foundation.login_bindings (tenant_id,leaf_user_id,river_user_id)
       VALUES ($1,$2,$3)`,
      [identityTenantId, leafUserId, riverUserId],
    );
  }

  async function addIdentity(): Promise<void> {
    await pool.query(
      `INSERT INTO leaf_foundation.identities
         (tenant_id,river_user_id,leaf_user_id,email,name,verified_at)
       VALUES ($1,$2,$3,$4,'Test identity',$5)`,
      [identityTenantId, riverUserId, leafUserId, `${randomUUID()}@example.test`, new Date()],
    );
  }

  beforeAll(async () => {
    await foundation.bootstrap();
    await pool.query(`
      CREATE TABLE IF NOT EXISTS leaf_foundation.login_bindings (
        tenant_id text NOT NULL,
        leaf_user_id text NOT NULL,
        river_user_id text NOT NULL,
        PRIMARY KEY (tenant_id,leaf_user_id),
        UNIQUE (tenant_id,river_user_id)
      )
    `);
  });

  afterAll(async () => {
    await pool.query(
      'DELETE FROM leaf_foundation.native_scope_events WHERE business_tenant_id=$1',
      [businessTenantId],
    );
    await pool.query(
      'DELETE FROM leaf_foundation.native_scope_bindings WHERE business_tenant_id=$1',
      [businessTenantId],
    );
    const identityTenants = [...generatedIdentityTenantIds];
    await pool.query('DELETE FROM leaf_foundation.login_bindings WHERE tenant_id=ANY($1::text[])', [
      identityTenants,
    ]);
    await pool.query('DELETE FROM leaf_foundation.identities WHERE tenant_id=ANY($1::text[])', [
      identityTenants,
    ]);
    await pool.end();
  });

  test('registers before bindSession, retries idempotently, and stays closed until identity exists', async () => {
    await expect(store.lookupRegisteredNamespace(basePrincipal)).resolves.toEqual({
      state: 'unregistered',
    });
    await addLoginBinding();
    const first = await store.registerVerifiedLoginScope({
      businessTenantId,
      identity,
      principal: basePrincipal,
      registration: 'newly-provisioned',
    });
    expect(first).toEqual({ scope: { kind: 'tenant', tenantId: identityTenantId }, revision: 1 });
    await expect(store.resolveRegisteredNamespace(basePrincipal)).resolves.toBeUndefined();
    await expect(store.lookupRegisteredNamespace(basePrincipal)).resolves.toEqual({
      state: 'pending-identity',
    });

    const retried = await store.registerVerifiedLoginScope({
      businessTenantId,
      identity,
      principal: { ...basePrincipal, tenantId: identityTenantId },
      registration: 'existing-named',
    });
    expect(retried).toEqual(first);
    await expect(
      store.assertRegisteredLoginScope({
        businessTenantId,
        identity,
        principal: basePrincipal,
      }),
    ).resolves.toBeUndefined();
    await expect(
      pool.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM leaf_foundation.native_scope_events WHERE business_tenant_id=$1',
        [businessTenantId],
      ),
    ).resolves.toMatchObject({ rows: [{ count: '1' }] });

    await addIdentity();
    await expect(
      store.resolveRegisteredNamespace({ ...basePrincipal, tenantId: identityTenantId }),
    ).resolves.toEqual({ kind: 'tenant', tenantId: identityTenantId });
  });

  test('provisioning retry assertion is read-only and rejects missing or mismatched rows', async () => {
    const retryIdentityTenantId = `${identityTenantId}-retry`;
    generatedIdentityTenantIds.add(retryIdentityTenantId);
    const retryRiverUserId = randomUUID().replaceAll('-', '').slice(0, 24);
    const retryLeafUserId = `${leafUserId}-retry`;
    const retryIdentity = {
      identityTenantId: retryIdentityTenantId,
      riverUserId: retryRiverUserId,
      leafUserId: retryLeafUserId,
    };
    const retryPrincipal: NativeScopePrincipal = {
      businessTenantId,
      nativeUserId: retryRiverUserId,
      provider: 'leaf',
      idOnTheSource: retryLeafUserId,
      createdAt,
      tenantId: retryIdentityTenantId,
    };
    await pool.query(
      `INSERT INTO leaf_foundation.login_bindings (tenant_id,leaf_user_id,river_user_id)
       VALUES ($1,$2,$3)`,
      [retryIdentityTenantId, retryLeafUserId, retryRiverUserId],
    );
    await store.registerVerifiedLoginScope({
      businessTenantId,
      identity: retryIdentity,
      principal: retryPrincipal,
      registration: 'newly-provisioned',
    });

    const eventsBefore = await pool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM leaf_foundation.native_scope_events WHERE business_tenant_id=$1',
      [businessTenantId],
    );
    await expect(
      store.assertRegisteredLoginScope({
        businessTenantId,
        identity: retryIdentity,
        principal: retryPrincipal,
      }),
    ).resolves.toBeUndefined();
    const eventsAfter = await pool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM leaf_foundation.native_scope_events WHERE business_tenant_id=$1',
      [businessTenantId],
    );
    expect(eventsAfter.rows[0].count).toBe(eventsBefore.rows[0].count);

    await pool.query(
      `UPDATE leaf_foundation.native_scope_events SET source_digest=$3
       WHERE business_tenant_id=$1 AND native_user_id=$2 AND revision=1`,
      [businessTenantId, retryRiverUserId, 'f'.repeat(64)],
    );
    await expect(
      store.assertRegisteredLoginScope({
        businessTenantId,
        identity: retryIdentity,
        principal: retryPrincipal,
      }),
    ).rejects.toMatchObject({ code: 'NATIVE_SCOPE_UNREGISTERED' });

    await expect(
      store.assertRegisteredLoginScope({
        businessTenantId: `${businessTenantId}-missing`,
        identity: retryIdentity,
        principal: retryPrincipal,
      }),
    ).rejects.toMatchObject({ code: 'NATIVE_SCOPE_UNREGISTERED' });
    await expect(
      store.assertRegisteredLoginScope({
        businessTenantId,
        identity: { ...retryIdentity, leafUserId: `${retryLeafUserId}-mismatch` },
        principal: retryPrincipal,
      }),
    ).rejects.toMatchObject({ code: 'NATIVE_SCOPE_IDENTITY_MISMATCH' });
  });

  test('imports a reviewed tenantless legacy scope and keeps it absent after User tenant binding', async () => {
    const legacyIdentityTenant = `${identityTenantId}-legacy`;
    generatedIdentityTenantIds.add(legacyIdentityTenant);
    const legacyRiverUserId = randomUUID().replaceAll('-', '').slice(0, 24);
    const legacyLeafUserId = `${leafUserId}-legacy`;
    const legacyNativeUserId = legacyRiverUserId;
    await pool.query(
      `INSERT INTO leaf_foundation.login_bindings (tenant_id,leaf_user_id,river_user_id)
       VALUES ($1,$2,$3)`,
      [legacyIdentityTenant, legacyLeafUserId, legacyRiverUserId],
    );
    await pool.query(
      `INSERT INTO leaf_foundation.identities
         (tenant_id,river_user_id,leaf_user_id,email,name,verified_at)
       VALUES ($1,$2,$3,$4,'Legacy identity',$5)`,
      [
        legacyIdentityTenant,
        legacyRiverUserId,
        legacyLeafUserId,
        `${randomUUID()}@example.test`,
        new Date(),
      ],
    );
    const principal = {
      businessTenantId,
      nativeUserId: legacyNativeUserId,
      provider: 'leaf' as const,
      idOnTheSource: legacyLeafUserId,
      createdAt,
    };
    const importPlan = {
      businessTenantId,
      identity: {
        identityTenantId: legacyIdentityTenant,
        riverUserId: legacyRiverUserId,
        leafUserId: legacyLeafUserId,
      },
      principal,
      scope: { kind: 'absent' as const },
      reviewedContentScope: { kind: 'absent' as const },
      sourceUserProofSha256: 'a'.repeat(64),
      receiptSha256: 'b'.repeat(64),
      reviewedByUserId: 'reviewer-1',
      importedByUserId: 'operator-2',
      reviewedAt: '2026-11-30T01:00:00.000Z',
      expectedRevision: null,
    };
    const imported = await reviewedStore.importReviewedLegacyScope(importPlan);
    expect(imported).toEqual({ scope: { kind: 'absent' }, revision: 1 });
    await expect(reviewedStore.importReviewedLegacyScope(importPlan)).resolves.toEqual(imported);
    const changedPlans = [
      { ...importPlan, importedByUserId: 'operator-other' },
      { ...importPlan, reviewedByUserId: 'reviewer-other' },
      { ...importPlan, reviewedAt: '2026-11-30T01:00:01.000Z' },
      { ...importPlan, sourceUserProofSha256: 'c'.repeat(64) },
      { ...importPlan, receiptSha256: 'd'.repeat(64) },
      { ...importPlan, principal: { ...principal, tenantId: legacyIdentityTenant } },
    ];
    for (const changed of changedPlans) {
      await expect(reviewedStore.importReviewedLegacyScope(changed)).rejects.toMatchObject({
        code: 'NATIVE_SCOPE_REVISION_CONFLICT',
      });
    }
    const existingEvents = await pool.query<{ count: string }>(
      'SELECT count(*) FROM leaf_foundation.native_scope_events WHERE business_tenant_id=$1 AND native_user_id=$2',
      [businessTenantId, legacyNativeUserId],
    );
    expect(existingEvents.rows[0].count).toBe('1');
    await expect(store.resolveRegisteredNamespace(principal)).resolves.toEqual({ kind: 'absent' });
    await expect(
      store.assertRegisteredLoginScope({
        businessTenantId,
        identity: {
          identityTenantId: legacyIdentityTenant,
          riverUserId: legacyRiverUserId,
          leafUserId: legacyLeafUserId,
        },
        principal,
      }),
    ).rejects.toMatchObject({ code: 'NATIVE_SCOPE_UNREGISTERED' });
    await expect(
      store.resolveRegisteredNamespace({ ...principal, tenantId: legacyIdentityTenant }),
    ).resolves.toEqual({ kind: 'absent' });
  });

  test('concurrent contradictory reviewed imports leave exactly one registration and event', async () => {
    const tenant = `${identityTenantId}-race-${randomUUID()}`;
    generatedIdentityTenantIds.add(tenant);
    const river = randomUUID().replaceAll('-', '').slice(0, 24);
    const leaf = `race-${randomUUID()}`;
    await pool.query(
      'INSERT INTO leaf_foundation.login_bindings (tenant_id,leaf_user_id,river_user_id) VALUES ($1,$2,$3)',
      [tenant, leaf, river],
    );
    await pool.query(
      `INSERT INTO leaf_foundation.identities
        (tenant_id,river_user_id,leaf_user_id,email,name,verified_at)
       VALUES ($1,$2,$3,$4,'Race identity',$5)`,
      [tenant, river, leaf, `${randomUUID()}@example.test`, new Date()],
    );
    const input = {
      businessTenantId,
      identity: { identityTenantId: tenant, riverUserId: river, leafUserId: leaf },
      principal: {
        nativeUserId: river,
        provider: 'leaf' as const,
        idOnTheSource: leaf,
        createdAt,
        tenantId: tenant,
      },
      scope: { kind: 'absent' as const },
      reviewedContentScope: { kind: 'absent' as const },
      sourceUserProofSha256: 'c'.repeat(64),
      receiptSha256: 'd'.repeat(64),
      reviewedByUserId: 'reviewer',
      importedByUserId: 'importer',
      reviewedAt: '2026-11-30T02:00:00.000Z',
      expectedRevision: null,
    };
    const named = { kind: 'tenant' as const, tenantId: tenant };
    await expect(
      reviewedStore.importReviewedLegacyScope({
        ...input,
        principal: { ...input.principal, tenantId: `${tenant}-other` },
      }),
    ).rejects.toMatchObject({ code: 'NATIVE_SCOPE_IDENTITY_MISMATCH' });
    const before = await pool.query<{ bindings: string; events: string }>(
      `SELECT (SELECT count(*) FROM leaf_foundation.native_scope_bindings WHERE business_tenant_id=$1 AND native_user_id=$2) AS bindings,
              (SELECT count(*) FROM leaf_foundation.native_scope_events WHERE business_tenant_id=$1 AND native_user_id=$2) AS events`,
      [businessTenantId, river],
    );
    expect(before.rows[0]).toEqual({ bindings: '0', events: '0' });
    const results = await Promise.allSettled([
      reviewedStore.importReviewedLegacyScope(input),
      reviewedStore.importReviewedLegacyScope({
        ...input,
        scope: named,
        reviewedContentScope: named,
      }),
    ]);
    expect(results.filter((item) => item.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((item) => item.status === 'rejected');
    expect(rejected).toMatchObject({
      status: 'rejected',
      reason: { code: 'NATIVE_SCOPE_REVISION_CONFLICT' },
    });
    const winningPlan =
      results[0].status === 'fulfilled'
        ? input
        : { ...input, scope: named, reviewedContentScope: named };
    const retries = await Promise.all([
      reviewedStore.importReviewedLegacyScope(winningPlan),
      reviewedStore.importReviewedLegacyScope(winningPlan),
    ]);
    expect(retries).toHaveLength(2);
    expect(retries[0]).toEqual(retries[1]);
    const counts = await pool.query<{ bindings: string; events: string }>(
      `SELECT (SELECT count(*) FROM leaf_foundation.native_scope_bindings WHERE business_tenant_id=$1 AND native_user_id=$2) AS bindings,
              (SELECT count(*) FROM leaf_foundation.native_scope_events WHERE business_tenant_id=$1 AND native_user_id=$2) AS events`,
      [businessTenantId, river],
    );
    expect(counts.rows[0]).toEqual({ bindings: '1', events: '1' });
  });

  test('rejects changed identity tenant and source principal and scopes by business tenant', async () => {
    await expect(
      store.resolveRegisteredNamespace({ ...basePrincipal, tenantId: `${identityTenantId}-other` }),
    ).rejects.toMatchObject({ code: 'NATIVE_SCOPE_IDENTITY_MISMATCH' });
    await expect(
      store.resolveRegisteredNamespace({ ...basePrincipal, idOnTheSource: `${leafUserId}-other` }),
    ).rejects.toMatchObject({ code: 'NATIVE_SCOPE_IDENTITY_MISMATCH' });
    await expect(
      store.registerVerifiedLoginScope({
        businessTenantId,
        identity: { ...identity, riverUserId: `${riverUserId}-other` },
        principal: basePrincipal,
        registration: 'newly-provisioned',
      }),
    ).rejects.toMatchObject({ code: 'NATIVE_SCOPE_IDENTITY_MISMATCH' });
    await expect(
      store.resolveRegisteredNamespace({
        ...basePrincipal,
        businessTenantId: `${businessTenantId}-other`,
      }),
    ).resolves.toBeUndefined();
  });

  test('rejects unreviewed or stale legacy imports', async () => {
    const absentIdentityTenant = `${identityTenantId}-unreviewed`;
    generatedIdentityTenantIds.add(absentIdentityTenant);
    const absentRiverUserId = randomUUID().replaceAll('-', '').slice(0, 24);
    const absentLeafUserId = `${leafUserId}-unreviewed`;
    const absentNativeUserId = absentRiverUserId;
    await pool.query(
      `INSERT INTO leaf_foundation.login_bindings (tenant_id,leaf_user_id,river_user_id)
       VALUES ($1,$2,$3)`,
      [absentIdentityTenant, absentLeafUserId, absentRiverUserId],
    );
    await pool.query(
      `INSERT INTO leaf_foundation.identities
         (tenant_id,river_user_id,leaf_user_id,email,name,verified_at)
       VALUES ($1,$2,$3,$4,'Unreviewed identity',$5)`,
      [
        absentIdentityTenant,
        absentRiverUserId,
        absentLeafUserId,
        `${randomUUID()}@example.test`,
        new Date(),
      ],
    );
    const principal = {
      businessTenantId,
      nativeUserId: absentNativeUserId,
      provider: 'leaf' as const,
      idOnTheSource: absentLeafUserId,
      createdAt,
    };
    const input = {
      businessTenantId,
      identity: {
        identityTenantId: absentIdentityTenant,
        riverUserId: absentRiverUserId,
        leafUserId: absentLeafUserId,
      },
      principal,
      scope: { kind: 'absent' as const },
      reviewedContentScope: { kind: 'absent' as const },
      sourceUserProofSha256: 'c'.repeat(64),
      receiptSha256: 'd'.repeat(64),
      reviewedByUserId: 'reviewer-3',
      importedByUserId: 'operator-4',
      reviewedAt: '2026-11-30T02:00:00.000Z',
    };
    await expect(
      reviewedStore.importReviewedLegacyScope({ ...input, expectedRevision: 5 }),
    ).rejects.toMatchObject({ code: 'NATIVE_SCOPE_REVISION_CONFLICT' });
    await expect(
      reviewedStore.importReviewedLegacyScope({
        ...input,
        reviewedByUserId: input.importedByUserId,
        expectedRevision: null,
      }),
    ).rejects.toMatchObject({ code: 'NATIVE_SCOPE_EVIDENCE_INVALID' });
    await expect(
      reviewedStore.importReviewedLegacyScope({
        ...input,
        reviewedContentScope: { kind: 'tenant', tenantId: absentIdentityTenant },
        expectedRevision: null,
      }),
    ).rejects.toMatchObject({ code: 'NATIVE_SCOPE_EVIDENCE_INVALID' });
    await expect(
      store.importReviewedLegacyScope({ ...input, expectedRevision: null }),
    ).rejects.toMatchObject({ code: 'NATIVE_SCOPE_IMPORT_NOT_AUTHORIZED' });
    await expect(
      store.registerVerifiedLoginScope({
        businessTenantId,
        identity,
        principal: {
          nativeUserId,
          provider: 'leaf',
          idOnTheSource: leafUserId,
          createdAt,
        },
        registration: 'newly-provisioned',
      }),
    ).rejects.toMatchObject({ code: 'NATIVE_SCOPE_IDENTITY_MISMATCH' });
  });
  test('does not reclassify a removed binding with retained provenance as unregistered', async () => {
    const id = randomUUID().replaceAll('-', '').slice(0, 24);
    const localIdentity = { ...identity, riverUserId: id, leafUserId: `deleted-${randomUUID()}` };
    const localPrincipal = {
      ...basePrincipal,
      nativeUserId: id,
      idOnTheSource: localIdentity.leafUserId,
    };
    await pool.query(
      'INSERT INTO leaf_foundation.login_bindings (tenant_id,leaf_user_id,river_user_id) VALUES ($1,$2,$3)',
      [identityTenantId, localIdentity.leafUserId, id],
    );
    await store.registerVerifiedLoginScope({
      businessTenantId,
      identity: localIdentity,
      principal: localPrincipal,
      registration: 'newly-provisioned',
    });
    await pool.query(
      'DELETE FROM leaf_foundation.native_scope_bindings WHERE business_tenant_id=$1 AND native_user_id=$2',
      [businessTenantId, id],
    );
    await expect(store.lookupRegisteredNamespace(localPrincipal)).rejects.toMatchObject({
      code: 'NATIVE_SCOPE_UNREGISTERED',
    });
  });
});

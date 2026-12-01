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

    await expect(
      store.registerVerifiedLoginScope({
        businessTenantId,
        identity,
        principal: { ...basePrincipal, tenantId: identityTenantId },
        registration: 'existing-named',
      }),
    ).resolves.toEqual(first);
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
      store.registerVerifiedLoginScope({
        businessTenantId,
        identity,
        principal: basePrincipal,
        registration: 'existing-named',
      }),
    ).resolves.toEqual(first);
    await expect(
      store.resolveRegisteredNamespace({ ...basePrincipal, tenantId: identityTenantId }),
    ).resolves.toEqual({ kind: 'tenant', tenantId: identityTenantId });
  });

  test('retries an existing absent-tenant registration until its identity is bound', async () => {
    const id = randomUUID().replaceAll('-', '').slice(0, 24);
    const leaf = `existing-${randomUUID()}`;
    const localIdentity = { identityTenantId, riverUserId: id, leafUserId: leaf };
    const principal = { businessTenantId, nativeUserId: id, provider: 'leaf' as const, idOnTheSource: leaf, createdAt };
    await pool.query(
      'INSERT INTO leaf_foundation.login_bindings (tenant_id,leaf_user_id,river_user_id) VALUES ($1,$2,$3)',
      [identityTenantId, leaf, id],
    );
    await store.registerVerifiedLoginScope({
      businessTenantId,
      identity: localIdentity,
      principal,
      registration: 'existing-named',
    });
    await expect(store.lookupRegisteredNamespace(principal)).resolves.toEqual({ state: 'pending-identity' });
    await expect(store.assertRegisteredLoginScope({ businessTenantId, identity: localIdentity, principal })).resolves.toBeUndefined();
    const stamped = { ...principal, tenantId: identityTenantId };
    await expect(store.assertRegisteredLoginScope({ businessTenantId, identity: localIdentity, principal: stamped })).resolves.toBeUndefined();
    await expect(store.assertRegisteredLoginScope({ businessTenantId, identity: localIdentity, principal: { ...stamped, tenantId: 'wrong-tenant' } })).rejects.toMatchObject({ code: 'NATIVE_SCOPE_IDENTITY_MISMATCH' });
    await pool.query('UPDATE leaf_foundation.native_scope_events SET source_digest=$3 WHERE business_tenant_id=$1 AND native_user_id=$2', [businessTenantId, id, 'f'.repeat(64)]);
    await expect(store.assertRegisteredLoginScope({ businessTenantId, identity: localIdentity, principal: stamped })).rejects.toMatchObject({ code: 'NATIVE_SCOPE_UNREGISTERED' });
    await pool.query('DELETE FROM leaf_foundation.native_scope_events WHERE business_tenant_id=$1 AND native_user_id=$2', [businessTenantId, id]);
    await expect(store.assertRegisteredLoginScope({ businessTenantId, identity: localIdentity, principal: stamped })).rejects.toMatchObject({ code: 'NATIVE_SCOPE_UNREGISTERED' });
    await pool.query(
      `INSERT INTO leaf_foundation.identities (tenant_id,river_user_id,leaf_user_id,email,name,verified_at)
       VALUES ($1,$2,$3,$4,'Test identity',clock_timestamp())`,
      [identityTenantId, id, leaf, `${randomUUID()}@example.test`],
    );
    await expect(store.lookupRegisteredNamespace(stamped)).resolves.toEqual({
      state: 'registered', scope: { kind: 'tenant', tenantId: identityTenantId },
    });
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

  test('uses the supplied transaction connection without acquiring or releasing another', async () => {
    const localId = randomUUID().replaceAll('-', '').slice(0, 24);
    const localLeafId = `connection-${randomUUID()}`;
    const localIdentity = { ...identity, riverUserId: localId, leafUserId: localLeafId };
    const localPrincipal = { ...basePrincipal, nativeUserId: localId, idOnTheSource: localLeafId };
    await pool.query(
      'INSERT INTO leaf_foundation.login_bindings (tenant_id,leaf_user_id,river_user_id) VALUES ($1,$2,$3)',
      [identityTenantId, localLeafId, localId],
    );
    await store.registerVerifiedLoginScope({
      businessTenantId,
      identity: localIdentity,
      principal: localPrincipal,
      registration: 'newly-provisioned',
    });
    await pool.query(
      `INSERT INTO leaf_foundation.identities (tenant_id,river_user_id,leaf_user_id,email,name,verified_at)
       VALUES ($1,$2,$3,$4,'Test identity',clock_timestamp())`,
      [identityTenantId, localId, localLeafId, `${randomUUID()}@example.test`],
    );
    const singlePool = new Pool({ connectionString: databaseUrl, max: 1, connectionTimeoutMillis: 1000 });
    const client = await singlePool.connect();
    try {
      await client.query('BEGIN');
      const singleStore = new LeafNativeScopeStore(singlePool);
      await expect(singleStore.lookupRegisteredNamespace(localPrincipal, client)).resolves.toEqual({
        state: 'registered',
        scope: { kind: 'tenant', tenantId: identityTenantId },
      });
      await expect(
        singleStore.lookupRegisteredNamespace({ ...localPrincipal, idOnTheSource: 'wrong' }, client),
      ).rejects.toMatchObject({ code: 'NATIVE_SCOPE_IDENTITY_MISMATCH' });
      await expect(client.query('SELECT 1')).resolves.toMatchObject({ rowCount: 1 });
      await expect(client.query('SELECT 1 / 0')).rejects.toMatchObject({ code: '22012' });
      await expect(singleStore.lookupRegisteredNamespace(localPrincipal, client)).rejects.toMatchObject({
        code: '25P02',
      });
      await client.query('ROLLBACK');
      await expect(client.query('SELECT 1')).resolves.toMatchObject({ rowCount: 1 });
    } finally {
      client.release();
      await singlePool.end();
    }
  });

  test('rejects a stored source subject that differs from the verified identity', async () => {
    const localId = randomUUID().replaceAll('-', '').slice(0, 24);
    const localLeafId = `source-${randomUUID()}`;
    const localIdentity = { ...identity, riverUserId: localId, leafUserId: localLeafId };
    const localPrincipal = { ...basePrincipal, nativeUserId: localId, idOnTheSource: localLeafId };
    await pool.query(
      'INSERT INTO leaf_foundation.login_bindings (tenant_id,leaf_user_id,river_user_id) VALUES ($1,$2,$3)',
      [identityTenantId, localLeafId, localId],
    );
    await pool.query(
      `INSERT INTO leaf_foundation.identities (tenant_id,river_user_id,leaf_user_id,email,name,verified_at)
       VALUES ($1,$2,$3,$4,'Test identity',clock_timestamp())`,
      [identityTenantId, localId, localLeafId, `${randomUUID()}@example.test`],
    );
    await store.registerVerifiedLoginScope({
      businessTenantId,
      identity: localIdentity,
      principal: localPrincipal,
      registration: 'existing-named',
    });
    const corruptSource = `corrupt-${randomUUID()}`;
    await pool.query(
      'UPDATE leaf_foundation.native_scope_bindings SET id_on_the_source=$3 WHERE business_tenant_id=$1 AND native_user_id=$2',
      [businessTenantId, localId, corruptSource],
    );
    await expect(
      store.lookupRegisteredNamespace({ ...localPrincipal, idOnTheSource: corruptSource }),
    ).rejects.toMatchObject({ code: 'NATIVE_SCOPE_IDENTITY_MISMATCH' });
  });

  test('registers and verifies a pending login on the caller transaction, then rolls it back', async () => {
    const localId = randomUUID().replaceAll('-', '').slice(0, 24);
    const localLeafId = `transaction-${randomUUID()}`;
    const localIdentity = { ...identity, riverUserId: localId, leafUserId: localLeafId };
    const localPrincipal = { ...basePrincipal, nativeUserId: localId, idOnTheSource: localLeafId };
    await pool.query(
      'INSERT INTO leaf_foundation.login_bindings (tenant_id,leaf_user_id,river_user_id) VALUES ($1,$2,$3)',
      [identityTenantId, localLeafId, localId],
    );
    const singlePool = new Pool({ connectionString: databaseUrl, max: 1, connectionTimeoutMillis: 1000 });
    const client = await singlePool.connect();
    try {
      await client.query('BEGIN');
      const singleStore = new LeafNativeScopeStore(singlePool);
      const input = {
        businessTenantId,
        identity: localIdentity,
        principal: localPrincipal,
        registration: 'existing-named' as const,
      };
      await expect(singleStore.registerVerifiedLoginScope(input, client)).resolves.toEqual({
        scope: { kind: 'tenant', tenantId: identityTenantId }, revision: 1,
      });
      await expect(singleStore.lookupRegisteredNamespace(localPrincipal, client)).resolves.toEqual({
        state: 'pending-identity',
      });
      await expect(singleStore.assertRegisteredLoginScope(input, client)).resolves.toBeUndefined();
      await client.query('ROLLBACK');
      await expect(singleStore.lookupRegisteredNamespace(localPrincipal, client)).resolves.toEqual({
        state: 'unregistered',
      });
      const events = await client.query(
        'SELECT 1 FROM leaf_foundation.native_scope_events WHERE business_tenant_id=$1 AND native_user_id=$2',
        [businessTenantId, localId],
      );
      expect(events.rows).toHaveLength(0);
    } finally {
      client.release();
      await singlePool.end();
    }
  });

  test('rejects new provisioning when the native user has no tenant', async () => {
    await expect(
      store.registerVerifiedLoginScope({
        businessTenantId,
        identity,
        principal: { nativeUserId, provider: 'leaf', idOnTheSource: leafUserId, createdAt },
        registration: 'newly-provisioned',
      }),
    ).rejects.toMatchObject({ code: 'NATIVE_SCOPE_IDENTITY_MISMATCH' });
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
    await pool.query(
      `INSERT INTO leaf_foundation.identities (tenant_id,river_user_id,leaf_user_id,email,name,verified_at)
       VALUES ($1,$2,$3,$4,'Test identity',clock_timestamp())`,
      [identityTenantId, id, localIdentity.leafUserId, `${randomUUID()}@example.test`],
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
    await expect(
      store.registerVerifiedLoginScope({
        businessTenantId,
        identity: localIdentity,
        principal: localPrincipal,
        registration: 'existing-named',
      }),
    ).rejects.toMatchObject({ code: 'NATIVE_SCOPE_CONFLICT' });
    await expect(
      store.registerVerifiedLoginScope({
        businessTenantId,
        identity: localIdentity,
        principal: localPrincipal,
        registration: 'newly-provisioned',
      }),
    ).rejects.toMatchObject({ code: 'NATIVE_SCOPE_CONFLICT' });
    const remaining = await pool.query(
      'SELECT 1 FROM leaf_foundation.native_scope_bindings WHERE business_tenant_id=$1 AND native_user_id=$2',
      [businessTenantId, id],
    );
    expect(remaining.rows).toHaveLength(0);
    const events = await pool.query(
      'SELECT 1 FROM leaf_foundation.native_scope_events WHERE business_tenant_id=$1 AND native_user_id=$2',
      [businessTenantId, id],
    );
    expect(events.rows).toHaveLength(1);
  });
});

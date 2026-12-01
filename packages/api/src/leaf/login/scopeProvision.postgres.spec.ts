import { Pool } from 'pg';
import { randomBytes, randomUUID } from 'node:crypto';
import type { VerifiedIdentity } from '../foundation/types';
import type { NativeScopePrincipal } from '../foundation/nativeScope';
import type { NativeLeafUser } from './provision';
import { LeafFoundation } from '../foundation/service';
import { LeafNativeScopeStore } from '../foundation/nativeScope';
import { createLeafNativeUserProvisioner } from './provision';
import { createLeafScopeProvisioning } from './scopeProvision';
import { getIsolatedPostgresTestDatabaseURL } from './postgres-test-guard';

const testDatabaseURL = getIsolatedPostgresTestDatabaseURL(process.env.LEAF_TEST_DATABASE_URL);
const integration = testDatabaseURL ? describe : describe.skip;

integration('PostgreSQL scope registration through the production provisioning adapter', () => {
  const pool = new Pool({
    connectionString: testDatabaseURL,
  });
  const foundation = new LeafFoundation({
    pool,
    accessClient: {
      getUserAccess: async () => {
        throw new Error('UNEXPECTED_EXTERNAL_ACCESS');
      },
    },
  });
  const store = new LeafNativeScopeStore(pool);
  let businessTenantId: string;
  let identityTenantId: string;
  let nativeUserId: string;
  let identity: VerifiedIdentity;
  let originalCreatedAt: Date;

  beforeAll(async () => {
    await foundation.bootstrap();
    // Exact bridge schema: these tests do not create a Login Bridge or contact an identity provider.
    await pool.query(`CREATE TABLE IF NOT EXISTS leaf_foundation.login_bindings (
      tenant_id text NOT NULL, leaf_user_id text NOT NULL, river_user_id text NOT NULL,
      PRIMARY KEY (tenant_id,leaf_user_id), UNIQUE (tenant_id,river_user_id)
    )`);
  });

  beforeEach(async () => {
    businessTenantId = `scope-business-${randomUUID()}`;
    identityTenantId = `scope-identity-${randomUUID()}`;
    nativeUserId = randomBytes(12).toString('hex');
    originalCreatedAt = new Date('2026-01-01T00:00:00.000Z');
    identity = {
      leafUserId: `scope-source-${randomUUID()}`,
      email: `scope-${randomUUID()}@example.org`,
      name: 'Isolated synthetic user',
      memberships: [],
    };
    await pool.query(
      `INSERT INTO leaf_foundation.login_bindings (tenant_id,leaf_user_id,river_user_id)
       VALUES ($1,$2,$3)`,
      [identityTenantId, identity.leafUserId, nativeUserId],
    );
  });

  afterEach(async () => {
    await pool.query(
      'DELETE FROM leaf_foundation.native_scope_events WHERE business_tenant_id=$1 AND native_user_id=$2',
      [businessTenantId, nativeUserId],
    );
    await pool.query(
      'DELETE FROM leaf_foundation.native_scope_bindings WHERE business_tenant_id=$1 AND native_user_id=$2',
      [businessTenantId, nativeUserId],
    );
    await pool.query(
      'DELETE FROM leaf_foundation.login_bindings WHERE tenant_id=$1 AND river_user_id=$2',
      [identityTenantId, nativeUserId],
    );
    await pool.query(
      'DELETE FROM leaf_foundation.identities WHERE tenant_id=$1 AND river_user_id=$2',
      [identityTenantId, nativeUserId],
    );
  });

  afterAll(async () => {
    await pool.end();
  });

  async function addVerifiedFoundationIdentity() {
    await pool.query(
      `INSERT INTO leaf_foundation.identities
        (tenant_id,river_user_id,leaf_user_id,email,name,verified_at)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [
        identityTenantId,
        nativeUserId,
        identity.leafUserId,
        identity.email,
        identity.name,
        new Date(),
      ],
    );
  }

  function user(named: boolean): NativeLeafUser {
    return {
      _id: { toString: () => nativeUserId },
      provider: 'leaf',
      idOnTheSource: identity.leafUserId,
      createdAt: originalCreatedAt,
      ...(named ? { tenantId: identityTenantId } : {}),
    };
  }

  function principal(value: NativeLeafUser): NativeScopePrincipal {
    return {
      businessTenantId,
      nativeUserId: value._id.toString(),
      provider: value.provider,
      idOnTheSource: value.idOnTheSource,
      createdAt: value.createdAt,
      ...(Object.prototype.hasOwnProperty.call(value, 'tenantId')
        ? { tenantId: value.tenantId }
        : {}),
    };
  }

  function provisionFixture(initial: NativeLeafUser | null, scopeStore = store) {
    // Only native Mongo IO is represented in memory; all scope persistence below is real PostgreSQL.
    let persisted = initial;
    const findNativeUser = jest.fn(async () => persisted);
    const createNativeUser = jest.fn(async () => {
      persisted = { ...user(true), leafWorkspaceSetupStatus: 'required' };
    });
    const bindNativeUserTenant = jest.fn(async () => {
      if (!persisted) throw new Error('SYNTHETIC_USER_MISSING');
      persisted.tenantId = identityTenantId;
    });
    const updateNativeUser = jest.fn(async () => {});
    const invalidateNativeUser = jest.fn(async () => {});
    const provision = createLeafNativeUserProvisioner({
      tenantId: identityTenantId,
      findNativeUser,
      createNativeUser,
      updateNativeUser,
      bindNativeUserTenant,
      registerNativeNamespace: createLeafScopeProvisioning(scopeStore, {
        businessTenantId,
        identityTenantId,
      }),
      invalidateNativeUser,
      reportFailure: jest.fn(),
    });
    return {
      provision,
      currentUser: () => persisted,
      findNativeUser,
      createNativeUser,
      bindNativeUserTenant,
      updateNativeUser,
      invalidateNativeUser,
    };
  }

  async function counts() {
    const result = await pool.query<{ bindings: string; events: string }>(
      `SELECT
        (SELECT count(*) FROM leaf_foundation.native_scope_bindings
         WHERE business_tenant_id=$1 AND native_user_id=$2) AS bindings,
        (SELECT count(*) FROM leaf_foundation.native_scope_events
         WHERE business_tenant_id=$1 AND native_user_id=$2) AS events`,
      [businessTenantId, nativeUserId],
    );
    return result.rows[0];
  }

  it('registers a newly reloaded named user before identities exist but only reads it after identity binding', async () => {
    const fixture = provisionFixture(null);
    await fixture.provision(nativeUserId, identity);
    const created = fixture.currentUser();
    if (!created) throw new Error('SYNTHETIC_USER_MISSING');

    expect(fixture.createNativeUser).toHaveBeenCalledTimes(1);
    expect(fixture.findNativeUser).toHaveBeenCalledTimes(2);
    expect(fixture.invalidateNativeUser).toHaveBeenCalledWith(nativeUserId);
    expect(await counts()).toEqual({ bindings: '1', events: '1' });
    expect(await store.resolveRegisteredNamespace(principal(created))).toBeUndefined();
    // First bindSession has not persisted its identity yet. Only the trusted creation row
    // may let provisioning retry; normal JWT reads must still remain closed.
    await fixture.provision(nativeUserId, identity);
    expect(fixture.createNativeUser).toHaveBeenCalledTimes(1);
    expect(await store.resolveRegisteredNamespace(principal(created))).toBeUndefined();
    expect(await counts()).toEqual({ bindings: '1', events: '1' });

    await addVerifiedFoundationIdentity();
    await expect(store.resolveRegisteredNamespace(principal(created))).resolves.toEqual({
      kind: 'tenant',
      tenantId: identityTenantId,
    });
    await fixture.provision(nativeUserId, identity);
    expect(await counts()).toEqual({ bindings: '1', events: '1' });
  });

  it.each([false, true])(
    'keeps reviewed absent content with User tenant already stamped: %s',
    async (alreadyStamped) => {
      await addVerifiedFoundationIdentity();
      const legacy = user(alreadyStamped);
      // Seed an already-registered absent scope in the isolated test DB. This verifies the
      // reader contract independently of the retired import writer.
      await pool.query(
        `INSERT INTO leaf_foundation.native_scope_bindings
          (business_tenant_id, identity_tenant_id, river_user_id, leaf_user_id, native_user_id,
           provider, id_on_the_source, native_user_created_at, native_user_tenant_present,
           native_user_tenant_id, scope_kind, registration_source, source_digest,
           source_user_proof_sha256, receipt_sha256, reviewed_by_user_id, imported_by_user_id,
           reviewed_at, revision)
         VALUES ($1,$2,$3,$4,$3,'leaf',$4,$5,$6,$7,'absent','reviewed_legacy',
                 $8,$8,$8,'fixture-reviewer','fixture-operator',clock_timestamp(),1)`,
        [
          businessTenantId,
          identityTenantId,
          nativeUserId,
          identity.leafUserId,
          legacy.createdAt,
          alreadyStamped,
          alreadyStamped ? identityTenantId : null,
          'a'.repeat(64),
        ],
      );
      await pool.query(
        `INSERT INTO leaf_foundation.native_scope_events
          (event_id,business_tenant_id,identity_tenant_id,river_user_id,leaf_user_id,
           native_user_id,native_user_tenant_present,native_user_tenant_id,revision,scope_kind,
           registration_source,source_digest)
         VALUES ($1,$2,$3,$4,$5,$4,$6,$7,1,'absent','reviewed_legacy',$8)`,
        [
          randomUUID(),
          businessTenantId,
          identityTenantId,
          nativeUserId,
          identity.leafUserId,
          alreadyStamped,
          alreadyStamped ? identityTenantId : null,
          'a'.repeat(64),
        ],
      );

      await expect(
        store.assertRegisteredLoginScope({
          businessTenantId,
          identity: {
            identityTenantId,
            riverUserId: nativeUserId,
            leafUserId: identity.leafUserId,
          },
          principal: principal(legacy),
        }),
      ).rejects.toMatchObject({ code: 'NATIVE_SCOPE_UNREGISTERED' });

      // A concurrent named registration that lost to the existing absent row must not
      // replace it, even if the caller previously observed no binding.
      await expect(
        store.registerVerifiedLoginScope({
          businessTenantId,
          identity: {
            identityTenantId,
            riverUserId: nativeUserId,
            leafUserId: identity.leafUserId,
          },
          principal: principal(legacy),
          registration: 'existing-named',
        }),
      ).rejects.toMatchObject({ code: 'NATIVE_SCOPE_CONFLICT' });

      const fixture = provisionFixture(legacy);
      await fixture.provision(nativeUserId, identity);
      const reloaded = fixture.currentUser();
      if (!reloaded) throw new Error('SYNTHETIC_USER_MISSING');

      expect(fixture.bindNativeUserTenant).toHaveBeenCalledTimes(alreadyStamped ? 0 : 1);
      expect(reloaded.tenantId).toBe(identityTenantId);
      await expect(store.resolveRegisteredNamespace(principal(reloaded))).resolves.toEqual({
        kind: 'absent',
      });
      await fixture.provision(nativeUserId, identity);
      expect(fixture.bindNativeUserTenant).toHaveBeenCalledTimes(alreadyStamped ? 0 : 1);
      expect(await counts()).toEqual({ bindings: '1', events: '1' });
    },
  );

  it.each([false, true])(
    'registers an existing user with a verified named or absent identity tenant: %s',
    async (named) => {
      await addVerifiedFoundationIdentity();
      const legacy = user(named);
      const fixture = provisionFixture(legacy);

      await expect(fixture.provision(nativeUserId, identity)).resolves.toBeUndefined();
      await expect(store.resolveRegisteredNamespace(principal(legacy))).resolves.toEqual({
        kind: 'tenant',
        tenantId: identityTenantId,
      });
      const provenance = await pool.query(
        'SELECT native_user_tenant_present FROM leaf_foundation.native_scope_bindings WHERE business_tenant_id=$1 AND native_user_id=$2',
        [businessTenantId, nativeUserId],
      );
      expect(provenance.rows).toEqual([{ native_user_tenant_present: named }]);
      expect(fixture.bindNativeUserTenant).toHaveBeenCalledTimes(named ? 0 : 1);
      await fixture.provision(nativeUserId, identity);
      expect(await counts()).toEqual({ bindings: '1', events: '1' });
    },
  );

  it('retries an absent-tenant user after DB registration succeeds but the binder fails', async () => {
    await addVerifiedFoundationIdentity();
    const existing = user(false);
    const fixture = provisionFixture(existing);
    fixture.bindNativeUserTenant.mockRejectedValueOnce(new Error('BIND_FAILED'));

    await expect(fixture.provision(nativeUserId, identity)).rejects.toThrow('BIND_FAILED');
    expect(existing).not.toHaveProperty('tenantId');
    expect(await counts()).toEqual({ bindings: '1', events: '1' });

    await expect(fixture.provision(nativeUserId, identity)).resolves.toBeUndefined();
    expect(existing.tenantId).toBe(identityTenantId);
    expect(await counts()).toEqual({ bindings: '1', events: '1' });
    await expect(store.resolveRegisteredNamespace(principal(existing))).resolves.toEqual({
      kind: 'tenant',
      tenantId: identityTenantId,
    });
  });

  it('retries after the native tenant bind succeeds but the caller transaction fails', async () => {
    await addVerifiedFoundationIdentity();
    const existing = user(false);
    const singlePool = new Pool({
      connectionString: testDatabaseURL,
      max: 1,
      connectionTimeoutMillis: 1000,
    });
    const fixture = provisionFixture(existing, new LeafNativeScopeStore(singlePool));
    const client = await singlePool.connect();
    try {
      await client.query('BEGIN');
      await fixture.provision(nativeUserId, identity, client);
      expect(existing.tenantId).toBe(identityTenantId);
      await expect(client.query('SELECT 1 / 0')).rejects.toMatchObject({ code: '22012' });
      await client.query('ROLLBACK');
      expect(await counts()).toEqual({ bindings: '0', events: '0' });

      await client.query('BEGIN');
      await fixture.provision(nativeUserId, identity, client);
      await client.query('COMMIT');
      expect(await counts()).toEqual({ bindings: '1', events: '1' });
      // The committed row records the native User state observed on this successful retry;
      // it does not prove what namespace older content used.
      const provenance = await pool.query(
        'SELECT native_user_tenant_present FROM leaf_foundation.native_scope_bindings WHERE business_tenant_id=$1 AND native_user_id=$2',
        [businessTenantId, nativeUserId],
      );
      expect(provenance.rows).toEqual([{ native_user_tenant_present: true }]);
      await expect(store.resolveRegisteredNamespace(principal(existing))).resolves.toEqual({
        kind: 'tenant',
        tenantId: identityTenantId,
      });
    } finally {
      client.release();
      await singlePool.end();
    }
  });

  it.each(['tenant', 'source'] as const)(
    'rejects a changed %s rather than reading or rewriting the registered namespace',
    async (changed) => {
      await addVerifiedFoundationIdentity();
      const fixture = provisionFixture(null);
      await fixture.provision(nativeUserId, identity);
      const named = fixture.currentUser();
      if (!named) throw new Error('SYNTHETIC_USER_MISSING');

      if (changed === 'tenant') named.tenantId = `other-tenant-${randomUUID()}`;
      else named.idOnTheSource = `other-source-${randomUUID()}`;

      await expect(store.resolveRegisteredNamespace(principal(named))).rejects.toMatchObject({
        code: 'NATIVE_SCOPE_IDENTITY_MISMATCH',
      });
      await expect(fixture.provision(nativeUserId, identity)).rejects.toMatchObject({
        code: changed === 'tenant' ? 'NATIVE_TENANT_CONFLICT' : 'NATIVE_IDENTITY_CONFLICT',
      });
      expect(await counts()).toEqual({ bindings: '1', events: '1' });
    },
  );

  it('keeps an existing user closed until the verified login binds its Foundation identity', async () => {
    const named = user(true);
    const fixture = provisionFixture(named);
    await expect(fixture.provision(nativeUserId, identity)).resolves.toBeUndefined();
    expect(await store.lookupRegisteredNamespace(principal(named))).toEqual({
      state: 'pending-identity',
    });
    await expect(fixture.provision(nativeUserId, identity)).resolves.toBeUndefined();
    expect(await counts()).toEqual({ bindings: '1', events: '1' });
    await addVerifiedFoundationIdentity();
    await expect(store.resolveRegisteredNamespace(principal(named))).resolves.toEqual({
      kind: 'tenant',
      tenantId: identityTenantId,
    });
  });

  it('retries an absent-tenant existing user after binding fails before identity creation', async () => {
    const existing = user(false);
    const fixture = provisionFixture(existing);
    fixture.bindNativeUserTenant.mockRejectedValueOnce(new Error('BIND_FAILED'));
    await expect(fixture.provision(nativeUserId, identity)).rejects.toThrow('BIND_FAILED');
    expect(existing).not.toHaveProperty('tenantId');
    expect(await store.lookupRegisteredNamespace(principal(existing))).toEqual({
      state: 'pending-identity',
    });
    await expect(fixture.provision(nativeUserId, identity)).resolves.toBeUndefined();
    expect(existing.tenantId).toBe(identityTenantId);
    await addVerifiedFoundationIdentity();
    await expect(store.resolveRegisteredNamespace(principal(existing))).resolves.toEqual({
      kind: 'tenant',
      tenantId: identityTenantId,
    });
    expect(await counts()).toEqual({ bindings: '1', events: '1' });
  });

  it('accepts an exact verified existing-named registration on login retry', async () => {
    await addVerifiedFoundationIdentity();
    const named = user(true);
    const verifiedIdentity = {
      identityTenantId,
      riverUserId: nativeUserId,
      leafUserId: identity.leafUserId,
    };
    await store.registerVerifiedLoginScope({
      businessTenantId,
      identity: verifiedIdentity,
      principal: principal(named),
      registration: 'existing-named',
    });
    await expect(
      store.assertRegisteredLoginScope({
        businessTenantId,
        identity: verifiedIdentity,
        principal: principal(named),
      }),
    ).resolves.toBeUndefined();
    expect(await counts()).toEqual({ bindings: '1', events: '1' });
  });

  it('keeps one namespace row and one audit event under repeated concurrent writer claims', async () => {
    await addVerifiedFoundationIdentity();
    const fixture = provisionFixture(null);
    await fixture.provision(nativeUserId, identity);
    const named = fixture.currentUser();
    if (!named) throw new Error('SYNTHETIC_USER_MISSING');
    const input = {
      businessTenantId,
      identity: { identityTenantId, riverUserId: nativeUserId, leafUserId: identity.leafUserId },
      principal: principal(named),
      registration: 'existing-named' as const,
    };

    const claims = await Promise.all([
      store.registerVerifiedLoginScope(input),
      store.registerVerifiedLoginScope(input),
    ]);

    expect(claims.map((claim) => claim.revision)).toEqual([1, 1]);
    expect(await counts()).toEqual({ bindings: '1', events: '1' });
    await expect(store.resolveRegisteredNamespace(principal(named))).resolves.toEqual({
      kind: 'tenant',
      tenantId: identityTenantId,
    });
  });
});

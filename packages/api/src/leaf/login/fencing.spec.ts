import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import type { AuthContext, VerifiedIdentity, IdentityFence } from '../foundation/types';
import { LeafFoundation } from '../foundation/service';
import { accessFixture } from '../foundation/fixtures';
import { getIsolatedPostgresTestDatabaseURL } from './postgres-test-guard';

const testDatabaseURL = getIsolatedPostgresTestDatabaseURL(process.env.LEAF_TEST_DATABASE_URL);
const integration = testDatabaseURL ? describe : describe.skip;
integration('database write fencing independent of connection-error notification', () => {
  const pool = new Pool({ connectionString: testDatabaseURL });
  const owner: AuthContext = {
    tenantId: `fence-test-${randomUUID()}`,
    riverUserId: 'synthetic-native-owner',
    leafUserId: '71',
    sessionId: randomUUID(),
  };
  const initial: VerifiedIdentity = {
    leafUserId: owner.leafUserId,
    email: 'fence@example.org',
    name: '',
    memberships: [{ groupId: '1', name: 'One', roles: ['ROLE_COMMUNITY_MANAGER'] }],
  };
  const foundation = new LeafFoundation({
    pool,
    accessClient: { getUserAccess: async (user, group) => accessFixture(user, group) },
  });
  const fence: IdentityFence = {
    generation: '8',
    // Explicitly isolate the database fence: no connection-error signal has arrived.
    assertActive: () => undefined,
  };
  beforeAll(async () => {
    await foundation.bootstrap();
    const expires = new Date(Date.now() + 86400000);
    await foundation.bindSession(owner, initial, expires);
    await foundation.refresh(owner, 'login', { requestId: randomUUID() });
    await pool.query(
      `INSERT INTO leaf_foundation.identity_leases(tenant_id,leaf_user_id,generation)
      VALUES($1,$2,9)`,
      [owner.tenantId, owner.leafUserId],
    );
    await foundation.bindSession(owner, { ...initial, memberships: [] }, expires);
  });
  afterAll(async () => pool.end());

  it('rejects an older generation before restoring memberships or creating a session', async () => {
    const stale = { ...owner, sessionId: randomUUID() };
    await expect(
      foundation.bindSession(stale, initial, new Date(Date.now() + 86400000), fence),
    ).rejects.toThrow('IDENTITY_LEASE_SUPERSEDED');
    expect(await foundation.listGroups(owner)).toEqual([]);
    const rows = await pool.query<{ revoked: boolean; payload: object | null }>(
      `SELECT m.revoked_at IS NOT NULL AS revoked,s.payload
      FROM leaf_foundation.memberships m JOIN leaf_foundation.snapshots s
      USING(tenant_id,river_user_id,group_id) WHERE m.tenant_id=$1 AND m.river_user_id=$2`,
      [owner.tenantId, owner.riverUserId],
    );
    expect(rows.rows).toEqual([{ revoked: true, payload: null }]);
    await expect(foundation.listGroups(stale)).rejects.toThrow('SESSION_INVALID');
  });

  it('rejects older snapshot synchronization before recording any successful job', async () => {
    const requestId = randomUUID();
    await expect(foundation.refresh(owner, 'manual', { requestId, fence })).rejects.toThrow(
      'IDENTITY_LEASE_SUPERSEDED',
    );
    const jobs = await pool.query(
      'SELECT job_id FROM leaf_foundation.jobs WHERE tenant_id=$1 AND job_id=$2',
      [owner.tenantId, requestId],
    );
    expect(jobs.rows).toEqual([]);
    expect(await foundation.listGroups(owner)).toEqual([]);
  });
});

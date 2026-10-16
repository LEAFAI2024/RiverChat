import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import type { AuthContext } from '../foundation/types';
import { LeafFoundation } from '../foundation/service';
import { accessFixture } from '../foundation/fixtures';
import { LeafDraftStore } from './drafts';
import { getIsolatedPostgresTestDatabaseURL } from './postgres-test-guard';

const testDatabaseURL = getIsolatedPostgresTestDatabaseURL(process.env.LEAF_TEST_DATABASE_URL);
const integration = testDatabaseURL ? describe : describe.skip;
integration('durable account-owned draft outbox', () => {
  const pool = new Pool({ connectionString: testDatabaseURL });
  const foundation = new LeafFoundation({
    pool,
    accessClient: {
      getUserAccess: async (userId, groupId) => accessFixture(userId, groupId),
    },
  });
  const store = new LeafDraftStore(pool, foundation);
  const tenantId = `draft-test-${randomUUID()}`;
  const a: AuthContext = {
    tenantId,
    riverUserId: 'draft-a',
    leafUserId: '11',
    sessionId: randomUUID(),
  };
  const b: AuthContext = {
    tenantId,
    riverUserId: 'draft-b',
    leafUserId: '12',
    sessionId: randomUUID(),
  };
  const draft = () => ({
    id: randomUUID(),
    room: { type: 'single' as const, groupIds: ['1'] },
    text: 'Isolated acceptance-test draft',
    updatedAt: new Date().toISOString(),
  });
  beforeAll(async () => {
    await foundation.bootstrap();
    await Promise.all([store.bootstrap(), store.bootstrap()]);
    for (const context of [a, b]) {
      await foundation.bindSession(
        context,
        {
          leafUserId: context.leafUserId,
          email: `${context.leafUserId}@example.org`,
          name: '',
          memberships: [{ groupId: '1', name: 'Test', roles: ['ROLE_COMMUNITY_MANAGER'] }],
        },
        new Date(Date.now() + 86400000),
      );
      await foundation.refresh(context, 'login', { requestId: randomUUID() });
    }
  });
  afterAll(async () => {
    await pool.end();
  });

  it('persists an exact operation once across concurrent retries', async () => {
    const input = draft();
    expect(await Promise.all([store.save(a, input), store.save(a, input)])).toEqual([input, input]);
    const rows = await store.list(a);
    expect(rows.filter((item) => item.id === input.id)).toEqual([input]);
  });
  it('rejects reuse of an operation ID with different content', async () => {
    const input = draft();
    await store.save(a, input);
    await expect(store.save(a, { ...input, text: 'Changed' })).rejects.toThrow(
      'IDEMPOTENCY_CONFLICT',
    );
    expect((await store.list(a)).find((item) => item.id === input.id)?.text).toBe(input.text);
  });
  it('cannot read another user records and isolates matching operation IDs', async () => {
    const input = draft();
    await store.save(a, input);
    expect((await store.list(b)).some((item) => item.id === input.id)).toBe(false);
    await store.save(b, { ...input, text: 'B private draft' });
    expect((await store.list(a)).find((item) => item.id === input.id)?.text).toBe(input.text);
    expect((await store.list(b)).find((item) => item.id === input.id)?.text).toBe(
      'B private draft',
    );
  });
  it('rejects unauthorized group and malformed input without writing', async () => {
    const input = draft();
    await expect(
      store.save(a, { ...input, room: { type: 'single', groupIds: ['outside'] } }),
    ).rejects.toThrow('DRAFT_SCOPE_NOT_AUTHORIZED');
    await expect(store.save(a, { ...input, text: '' })).rejects.toThrow('INVALID_DRAFT');
    expect((await store.list(a)).some((item) => item.id === input.id)).toBe(false);
  });
  it('blocks draft upload and retrieval after logout', async () => {
    await foundation.logout(b);
    await expect(store.save(b, draft())).rejects.toThrow('SESSION_INVALID');
    await expect(store.list(b)).rejects.toThrow('SESSION_INVALID');
  });
});

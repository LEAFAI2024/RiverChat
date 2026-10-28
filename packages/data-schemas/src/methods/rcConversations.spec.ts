import { createHash } from 'node:crypto';
import type { RcConnection, RcPool } from './rcAccounts';
import { createRcConversationStore } from './rcConversations';

const actor = {
  tenantId: 'tenant',
  riverUserId: 'B',
  leafUserId: 'leaf-B',
  sessionId: 'a'.repeat(64),
};

function fixture() {
  const query = jest.fn(
    async (
      sql: string,
      _parameters?: readonly (string | number | null)[],
    ): Promise<{ rows: object[] }> => {
      if (sql.includes('SELECT r.project_id')) return { rows: [{ project_id: 'site' }] };
      return { rows: [] };
    },
  );
  const release = jest.fn();
  const pool: RcPool = { connect: async () => ({ query, release }) as RcConnection };
  return { store: createRcConversationStore(pool), query, release };
}

it('binds a fresh server-generated conversation and single project in one transaction', async () => {
  const f = fixture();
  const result = await f.store.createNew(actor, 'RC-003', 2);
  expect(result).toEqual({
    tenantId: 'tenant',
    conversationId: expect.stringMatching(/^[a-f0-9-]{36}$/),
    rcId: 'RC-003',
    projectId: 'site',
    sourceUserId: 'B',
  });
  const check = f.query.mock.calls.find(([sql]) => sql.includes('SELECT r.project_id'));
  expect(check?.[0]).toContain('FOR SHARE OF r,i,m,s,b');
  expect(check?.[1]).toEqual([
    'tenant',
    'RC-003',
    'B',
    2,
    'leaf-B',
    createHash('sha256').update(actor.sessionId).digest('hex'),
  ]);
  const scope = f.query.mock.calls.find(([sql]) =>
    sql.includes('INSERT INTO leaf_foundation.conversations'),
  );
  expect(scope?.[1]).toEqual([
    'tenant',
    'B',
    result?.conversationId,
    JSON.stringify({ type: 'single', groupIds: ['site'] }),
  ]);
  const binding = f.query.mock.calls.find(([sql]) =>
    sql.includes('INSERT INTO leaf_foundation.rc_conversation_bindings'),
  );
  expect(binding?.[1]).toEqual(['tenant', result?.conversationId, 'RC-003', 'site', 'B']);
  expect(f.query.mock.calls[f.query.mock.calls.length - 1]?.[0]).toBe('COMMIT');
  expect(f.release).toHaveBeenCalledTimes(1);
});

it('returns unavailable without creating scope or binding if the current RC/session check fails', async () => {
  const f = fixture();
  f.query.mockResolvedValue({ rows: [] });
  expect(await f.store.createNew(actor, 'RC-003', 2)).toBeNull();
  expect(f.query.mock.calls.some(([sql]) => sql.startsWith('INSERT'))).toBe(false);
  expect(f.query.mock.calls[f.query.mock.calls.length - 1]?.[0]).toBe('ROLLBACK');
});

it('rolls back native scope when provenance insert fails', async () => {
  const f = fixture();
  const previous = f.query.getMockImplementation();
  f.query.mockImplementation(async (sql) => {
    if (sql.includes('INSERT INTO leaf_foundation.rc_conversation_bindings'))
      throw new Error('synthetic failure');
    return previous!(sql);
  });
  await expect(f.store.createNew(actor, 'RC-003', 2)).rejects.toThrow('synthetic failure');
  expect(f.query.mock.calls[f.query.mock.calls.length - 1]?.[0]).toBe('ROLLBACK');
  expect(f.release).toHaveBeenCalledTimes(1);
});

it('rejects malformed identities, sessions and versions before opening a connection', async () => {
  const f = fixture();
  await expect(
    f.store.createNew({ ...actor, sessionId: 'invalid' }, 'RC-003', 2),
  ).rejects.toThrow();
  await expect(f.store.createNew(actor, 'RC-003', -1)).rejects.toThrow();
  expect(f.query).not.toHaveBeenCalled();
});

it('looks up provenance within the trusted tenant and preserves absence and failure', async () => {
  const f = fixture();
  const conversationId = '59fa5b32-0131-4cb4-82de-99e1c3a00a09';
  expect(await f.store.findBinding('tenant', conversationId)).toBeNull();
  expect(f.query).toHaveBeenCalledWith(
    expect.stringContaining('WHERE tenant_id=$1 AND conversation_id=$2'),
    ['tenant', conversationId],
  );
  f.query.mockRejectedValueOnce(new Error('database unavailable'));
  await expect(f.store.findBinding('tenant', conversationId)).rejects.toThrow(
    'database unavailable',
  );
  expect(f.release).toHaveBeenCalledTimes(2);
});

it('does not accept a binding returned for a different tenant', async () => {
  const f = fixture();
  const id = '59fa5b32-0131-4cb4-82de-99e1c3a00a09';
  f.query.mockResolvedValueOnce({
    rows: [
      {
        tenant_id: 'other',
        conversation_id: id,
        rc_id: 'RC-003',
        project_id: 'site',
        source_user_id: 'B',
      },
    ],
  });
  await expect(f.store.findBinding('tenant', id)).rejects.toThrow(
    'INVALID_RC_CONVERSATION_BINDING',
  );
});

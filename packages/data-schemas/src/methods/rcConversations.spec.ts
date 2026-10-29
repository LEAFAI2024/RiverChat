import { createHash } from 'node:crypto';
import type { RcConnection, RcPool } from './rcAccounts';
import { createRcConversationStore } from './rcConversations';

const actor = {
  tenantId: 'tenant',
  riverUserId: 'B',
  leafUserId: 'leaf-B',
  sessionId: 'a'.repeat(64),
};
const conversationId = '59fa5b32-0131-4cb4-82de-99e1c3a00a09';
const creationToken = '876b5996-e7e6-4bc1-b14d-a165a997da3b';
const storageOwnerId = 'native-owner-B';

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
  const result = await f.store.createNew(
    actor,
    'RC-003',
    2,
    conversationId,
    creationToken,
    storageOwnerId,
  );
  expect(result).toEqual({
    tenantId: 'tenant',
    conversationId,
    rcId: 'RC-003',
    projectId: 'site',
    sourceUserId: 'B',
    storageOwnerId,
    creationToken,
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
  expect(binding?.[1]).toEqual([
    'tenant',
    result?.conversationId,
    'RC-003',
    'site',
    'B',
    storageOwnerId,
    creationToken,
  ]);
  expect(f.query.mock.calls[f.query.mock.calls.length - 1]?.[0]).toBe('COMMIT');
  expect(f.release).toHaveBeenCalledTimes(1);
});

it('returns unavailable without creating scope or binding if the current RC/session check fails', async () => {
  const f = fixture();
  f.query.mockResolvedValue({ rows: [] });
  expect(
    await f.store.createNew(actor, 'RC-003', 2, conversationId, creationToken, storageOwnerId),
  ).toBeNull();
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
  await expect(
    f.store.createNew(actor, 'RC-003', 2, conversationId, creationToken, storageOwnerId),
  ).rejects.toThrow('synthetic failure');
  expect(f.query.mock.calls[f.query.mock.calls.length - 1]?.[0]).toBe('ROLLBACK');
  expect(f.release).toHaveBeenCalledTimes(1);
});

it('rejects malformed identities, sessions and versions before opening a connection', async () => {
  const f = fixture();
  await expect(
    f.store.createNew(
      { ...actor, sessionId: 'invalid' },
      'RC-003',
      2,
      conversationId,
      creationToken,
      storageOwnerId,
    ),
  ).rejects.toThrow();
  await expect(
    f.store.createNew(actor, 'RC-003', -1, conversationId, creationToken, storageOwnerId),
  ).rejects.toThrow();
  await expect(
    f.store.createNew(actor, 'RC-003', 2, 'not-a-uuid', creationToken, storageOwnerId),
  ).rejects.toThrow();
  expect(f.query).not.toHaveBeenCalled();
});

it('looks up provenance within the trusted tenant and preserves absence and failure', async () => {
  const f = fixture();
  const conversationId = '59fa5b32-0131-4cb4-82de-99e1c3a00a09';
  expect(await f.store.findBinding('tenant', conversationId)).toBeNull();
  expect(f.query).toHaveBeenCalledWith(
    expect.stringContaining('WHERE b.tenant_id=$1 AND b.conversation_id=$2'),
    ['tenant', conversationId],
  );
  f.query.mockRejectedValueOnce(new Error('database unavailable'));
  await expect(f.store.findBinding('tenant', conversationId)).rejects.toThrow(
    'database unavailable',
  );
  expect(f.release).toHaveBeenCalledTimes(2);
});

it('excludes legacy or malformed storage owners from ordinary history', async () => {
  const f = fixture();
  f.query.mockResolvedValueOnce({
    rows: [
      { conversation_id: 'legacy', storage_owner_id: null, actor_is_authorized: true },
      { conversation_id: 'empty', storage_owner_id: '', actor_is_authorized: true },
      { conversation_id: 'trim', storage_owner_id: '\towner\n', actor_is_authorized: true },
      { conversation_id: 'long', storage_owner_id: 'x'.repeat(257), actor_is_authorized: true },
      { conversation_id: 'revoked', storage_owner_id: storageOwnerId, actor_is_authorized: false },
      { conversation_id: 'prior-owner', storage_owner_id: 'another-native-owner', actor_is_authorized: true },
      { conversation_id: 'authorized', storage_owner_id: storageOwnerId, actor_is_authorized: true },
    ],
  });

  await expect(f.store.listInaccessibleIds(actor, storageOwnerId)).resolves.toEqual([
    'legacy',
    'empty',
    'trim',
    'long',
    'revoked',
    'prior-owner',
  ]);
  expect(f.query).toHaveBeenCalledWith(
    expect.stringContaining('actor_is_authorized'),
    [
      actor.tenantId,
      actor.riverUserId,
      actor.leafUserId,
      createHash('sha256').update(actor.sessionId).digest('hex'),
    ],
  );
});

it('reads legacy bindings without a creation token but never treats them as a cleanup match', async () => {
  const f = fixture();
  f.query.mockResolvedValueOnce({
    rows: [
      {
        tenant_id: 'tenant',
        conversation_id: conversationId,
        rc_id: 'RC-003',
        project_id: 'site',
        source_user_id: 'B',
        storage_owner_id: null,
        creation_token: null,
      },
    ],
  });
  await expect(f.store.findBinding('tenant', conversationId)).resolves.toMatchObject({
    creationToken: null,
  });
  f.query.mockImplementation(async (sql) =>
    sql.includes('SELECT source_user_id')
      ? { rows: [{ source_user_id: 'B', creation_token: null }] }
      : { rows: [] },
  );
  await expect(f.store.releaseNew('tenant', 'B', conversationId, creationToken)).resolves.toBe(
    false,
  );
  expect(f.query.mock.calls.some(([sql]) => sql.startsWith('DELETE'))).toBe(false);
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
        storage_owner_id: null,
        creation_token: creationToken,
      },
    ],
  });
  await expect(f.store.findBinding('tenant', id)).rejects.toThrow(
    'INVALID_RC_CONVERSATION_BINDING',
  );
});

it('does not release a binding owned by another source user', async () => {
  const f = fixture();
  f.query.mockImplementation(async (sql) =>
    sql.includes('SELECT source_user_id')
      ? { rows: [{ source_user_id: 'other-user', creation_token: creationToken }] }
      : { rows: [] },
  );
  await expect(f.store.releaseNew('tenant', 'B', conversationId, creationToken)).resolves.toBe(
    false,
  );
  expect(f.query.mock.calls.map(([sql]) => sql)).toContain('ROLLBACK');
  expect(f.query.mock.calls.some(([sql]) => sql.startsWith('DELETE'))).toBe(false);
});

it('releases only the matching binding and parent scope in one transaction', async () => {
  const f = fixture();
  f.query.mockImplementation(async (sql) =>
    sql.includes('SELECT source_user_id')
      ? { rows: [{ source_user_id: 'B', creation_token: creationToken }] }
      : { rows: [] },
  );
  await expect(f.store.releaseNew('tenant', 'B', conversationId, creationToken)).resolves.toBe(
    true,
  );
  expect(
    f.query.mock.calls.find(([sql]) =>
      sql.includes('DELETE FROM leaf_foundation.rc_conversation_bindings'),
    )?.[1],
  ).toEqual(['tenant', conversationId, 'B', creationToken]);
  expect(f.query.mock.calls[f.query.mock.calls.length - 1]?.[0]).toBe('COMMIT');
});

it('does not delete an unrelated Group conversation when no RC binding exists', async () => {
  const f = fixture();
  await expect(f.store.releaseNew('tenant', 'B', conversationId, creationToken)).resolves.toBe(
    true,
  );
  expect(f.query.mock.calls.some(([sql]) => sql.startsWith('DELETE'))).toBe(false);
  expect(f.query.mock.calls[f.query.mock.calls.length - 1]?.[0]).toBe('COMMIT');
});

it('does not release a same-owner binding created by a concurrent request', async () => {
  const f = fixture();
  const winningToken = 'cc75c224-1300-4531-8b79-69440985770c';
  f.query.mockImplementation(async (sql) =>
    sql.includes('SELECT source_user_id')
      ? { rows: [{ source_user_id: 'B', creation_token: winningToken }] }
      : { rows: [] },
  );
  await expect(f.store.releaseNew('tenant', 'B', conversationId, creationToken)).resolves.toBe(
    false,
  );
  expect(f.query.mock.calls.some(([sql]) => sql.startsWith('DELETE'))).toBe(false);
  expect(f.query.mock.calls[f.query.mock.calls.length - 1]?.[0]).toBe('ROLLBACK');
});

it('releases an unbound Group scope only after locking its parent row', async () => {
  const f = fixture();
  f.query.mockImplementation(async (sql) =>
    sql.includes('FROM leaf_foundation.conversations')
      ? { rows: [{ conversation_id: conversationId }] }
      : { rows: [] },
  );
  await expect(f.store.releaseUnboundNew('tenant', 'B', conversationId)).resolves.toBe(true);
  const parentLock = f.query.mock.calls.findIndex(([sql]) =>
    sql.includes('FROM leaf_foundation.conversations'),
  );
  const bindingCheck = f.query.mock.calls.findIndex(
    ([sql]) =>
      sql.includes('FROM leaf_foundation.rc_conversation_bindings') && sql.startsWith('SELECT'),
  );
  expect(parentLock).toBeGreaterThan(-1);
  expect(f.query.mock.calls[parentLock]?.[0]).toContain('FOR UPDATE');
  expect(bindingCheck).toBeGreaterThan(parentLock);
  expect(f.query.mock.calls[f.query.mock.calls.length - 1]?.[0]).toBe('COMMIT');
});

it('refuses to release a Group scope once an RC binding exists', async () => {
  const f = fixture();
  f.query.mockImplementation(async (sql) => {
    if (sql.includes('FROM leaf_foundation.conversations'))
      return { rows: [{ conversation_id: conversationId }] };
    if (sql.includes('FROM leaf_foundation.rc_conversation_bindings') && sql.startsWith('SELECT'))
      return { rows: [{ conversation_id: conversationId }] };
    return { rows: [] };
  });
  await expect(f.store.releaseUnboundNew('tenant', 'B', conversationId)).resolves.toBe(false);
  expect(f.query.mock.calls.some(([sql]) => sql.startsWith('DELETE'))).toBe(false);
  expect(f.query.mock.calls[f.query.mock.calls.length - 1]?.[0]).toBe('ROLLBACK');
});

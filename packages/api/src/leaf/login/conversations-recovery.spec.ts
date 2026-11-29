import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { LeafConversationStore } from './conversations';
import type { LeafFoundation } from '../foundation/service';

const owner = {
  tenantId: 'tenant-a',
  riverUserId: 'user-a',
  leafUserId: 'leaf-a',
  sessionId: 'session-a',
};
const room = { type: 'single' as const, groupIds: ['764'] };
const conversationId = 'a0000000-0000-4000-8000-000000000001';

function setup(rowCounts: number[]) {
  const query = jest.fn().mockImplementation(async (statement: string) => ({
    rowCount: ['BEGIN', 'COMMIT', 'ROLLBACK'].includes(statement) ? null : (rowCounts.shift() ?? 0),
  }));
  const client = { query, release: jest.fn() };
  const connect = jest.fn().mockResolvedValue(client);
  const store = new LeafConversationStore({ connect } as unknown as Pool, {} as LeafFoundation);
  return { store, connect, query, client };
}

it('atomically removes only the missing conversation pointer and its exact scoped binding', async () => {
  const { store, connect, query, client } = setup([1, 0]);

  await expect(store.removeMissingMasterConversation(owner, room, conversationId)).resolves.toBe(
    true,
  );

  expect(connect).toHaveBeenCalledTimes(1);
  expect(query).toHaveBeenCalledTimes(4);
  expect(query.mock.calls[0][0]).toBe('BEGIN');
  const [pointerStatement, pointerParameters] = query.mock.calls[1] as [string, unknown[]];
  expect(pointerStatement).toContain('DELETE FROM leaf_foundation.personal_master_chats');
  expect(pointerStatement).toContain(
    'tenant_id=$1 AND river_user_id=$2 AND scope_key=$3 AND conversation_id=$4',
  );
  expect(pointerParameters).toEqual([
    owner.tenantId,
    owner.riverUserId,
    createHash('sha256').update(JSON.stringify(room)).digest('hex'),
    conversationId,
  ]);
  const [bindingStatement, bindingParameters] = query.mock.calls[2] as [string, unknown[]];
  expect(bindingStatement).toContain('DELETE FROM leaf_foundation.conversations AS binding');
  expect(bindingStatement).toContain('FROM leaf_foundation.personal_master_chats');
  expect(bindingStatement).toContain('FROM leaf_foundation.personal_agent_chats');
  expect(bindingParameters).toEqual([owner.tenantId, owner.riverUserId, conversationId]);
  expect(query.mock.calls[3][0]).toBe('COMMIT');
  expect(client.release).toHaveBeenCalledTimes(1);
});

it('reports that the exact pointer was not removed when another conversation won the scope', async () => {
  const { store, query, client } = setup([0]);
  await expect(store.removeMissingMasterConversation(owner, room, conversationId)).resolves.toBe(
    false,
  );
  expect(query.mock.calls.map(([statement]) => statement)).toEqual([
    'BEGIN',
    expect.any(String),
    'COMMIT',
  ]);
  expect(client.release).toHaveBeenCalledTimes(1);
});

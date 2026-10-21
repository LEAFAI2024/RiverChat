import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { WhatsAppManualSend } from './send';

const owner = { tenantId: 'fixture-tenant', riverUserId: 'fixture-owner' };
const accountId = randomUUID();

function fixture() {
  const rows = Array.from({ length: 26 }, (_, index) => ({
    account_id: accountId,
    approval_id: randomUUID(),
    conversation_id: 'fixture-conversation',
    assistant_message_id: `answer-${index}`,
    recipients: ['60123456789@s.whatsapp.net'],
    created_at: new Date(Date.UTC(2026, 9, 14, 8, 0, 0, 0 - index)),
    cursor_created_at: `2026-10-14T08:00:00.${String(999999 - index).padStart(6, '0')}Z`,
  }));
  const query = jest.fn(async (sql: string, _params?: unknown[]) =>
    sql.includes('SELECT r.account_id') ? { rows } : { rows: [] },
  );
  const client = { query, release: jest.fn() } as unknown as PoolClient;
  const pool = { connect: jest.fn(async () => client) } as unknown as Pool;
  const service = new WhatsAppManualSend(pool, { prepare: jest.fn(), send: jest.fn() });
  return { service, pool, query, rows };
}

test('history returns only bounded summaries and uses the owner as SQL scope', async () => {
  const { service, query, rows } = fixture();
  const authorize = jest.fn(async () => {});
  const result = await service.approvalHistory(owner, 'fixture-conversation', undefined, authorize);
  expect(result.items).toHaveLength(25);
  expect(result.items[0]).toEqual({
    accountId,
    approvalId: rows[0].approval_id,
    conversationId: 'fixture-conversation',
    assistantMessageId: 'answer-0',
    recipients: ['60123456789@s.whatsapp.net'],
    createdAt: rows[0].created_at.toISOString(),
  });
  expect(result.nextCursor).toEqual(expect.any(String));
  expect(JSON.parse(Buffer.from(result.nextCursor!, 'base64url').toString('utf8'))).toEqual({
    createdAt: rows[24].cursor_created_at,
    approvalId: rows[24].approval_id,
  });
  expect(authorize).toHaveBeenCalledTimes(2);
  const select = query.mock.calls.find(([sql]) => sql.includes('SELECT r.account_id'));
  expect(select?.[1]).toEqual([
    owner.tenantId,
    owner.riverUserId,
    'fixture-conversation',
    null,
    null,
  ]);
  expect(select?.[0]).toContain('a.source_account_ref=r.source_account_ref');
});

test('invalid history cursor fails before database access', async () => {
  const { service, pool } = fixture();
  await expect(
    service.approvalHistory(owner, 'fixture-conversation', 'bad', async () => {}),
  ).rejects.toThrow('WHATSAPP_APPROVAL_INPUT_INVALID');
  expect(pool.connect).not.toHaveBeenCalled();
});

test('unscoped history preserves each conversation and authorizes the owner', async () => {
  const { service, query, rows } = fixture();
  rows[0].conversation_id = 'second-conversation';
  const authorize = jest.fn(async () => {});
  const result = await service.approvalHistory(owner, undefined, undefined, authorize);
  expect(result.items[0].conversationId).toBe('second-conversation');
  expect(result.items[1].conversationId).toBe('fixture-conversation');
  expect(authorize).toHaveBeenCalledTimes(2);
  const select = query.mock.calls.find(([sql]) => sql.includes('SELECT r.account_id'));
  expect(select?.[1]).toEqual([owner.tenantId, owner.riverUserId, null, null, null]);
  expect(select?.[0]).toContain('a.source_account_ref=r.source_account_ref');
});

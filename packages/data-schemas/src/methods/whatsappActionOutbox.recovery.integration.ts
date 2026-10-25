import { Pool } from 'pg';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, before, beforeEach, after } from 'node:test';
import { actionLogItemSchema } from 'librechat-data-provider';
import type { ActionLogItem } from 'librechat-data-provider';
import { WhatsAppActionOutbox } from './whatsappActionOutbox';

const url = new URL(process.env.WHATSAPP_PLAN_RECOVERY_TEST_URL ?? '');
if (url.hostname !== 'wa-plan-recovery-postgres' || url.pathname !== '/wa_plan_recovery_synthetic')
  throw new Error('PLAN_RECOVERY_DATABASE_NOT_ISOLATED');
const pool = new Pool({ connectionString: url.toString(), max: 4 });
const outbox = new WhatsAppActionOutbox(pool);
const owner = { tenantId: 'synthetic-tenant', userId: 'synthetic-owner' };
const query = (afterId?: string, limit = 1000) =>
  outbox.listUnfinishedPlans({ tenantId: owner.tenantId, afterId, limit });

function plan(changes: Partial<ActionLogItem> = {}): ActionLogItem {
  return actionLogItemSchema.parse({
    eventId: randomUUID(),
    actionId: randomUUID(),
    instructionId: 'synthetic-human',
    sourceKind: 'message',
    contentOrigin: 'ai_draft',
    conversationId: 'synthetic-conversation',
    instructionMessageId: 'synthetic-human',
    attempt: 1,
    eventType: 'action_planned',
    actor: 'ai',
    actorId: 'synthetic-agent',
    sourceReference: 'message:synthetic-human',
    status: 'awaiting_approval',
    createdAt: '2026-10-25T00:00:00.000Z',
    groupId: '764',
    projectId: '764',
    relatedObject: { type: 'agent_run', id: 'synthetic-assistant:1000' },
    ...changes,
  });
}
async function enqueue(event: ActionLogItem, scope = owner): Promise<void> {
  await outbox.enqueueEvents({ ...scope, events: [event] });
}
function outcome(
  event: ActionLogItem,
  eventType: ActionLogItem['eventType'],
  status: ActionLogItem['status'],
  changes: Partial<ActionLogItem> = {},
): ActionLogItem {
  return actionLogItemSchema.parse({
    ...event,
    eventId: randomUUID(),
    eventType,
    status,
    executionEvidence: 'Synthetic actual operation receipt',
    ...changes,
  });
}
before(() => outbox.bootstrap());
beforeEach(async () => {
  await pool.query('TRUNCATE leaf_whatsapp.action_outbox RESTART IDENTITY');
});
after(() => pool.end());

test('an empty exact tenant returns an actual empty result', async () => {
  assert.deepEqual(await query(), []);
  await enqueue(plan(), { ...owner, tenantId: 'other-tenant' });
  assert.deepEqual(await query(), []);
});

test('delivered plans remain discoverable and a READ ONLY transaction leaves all delivery fields untouched', async () => {
  const event = plan();
  await enqueue(event);
  await pool.query(
    'UPDATE leaf_whatsapp.action_outbox SET delivered_at=clock_timestamp(),attempts=3,last_error_code=$1',
    ['SYNTHETIC_PREVIOUS_DELIVERY'],
  );
  const beforeRows = (
    await pool.query(
      'SELECT row_to_json(t) AS value FROM leaf_whatsapp.action_outbox t ORDER BY id',
    )
  ).rows;
  const client = await pool.connect();
  try {
    await client.query('BEGIN READ ONLY');
    const reader = new WhatsAppActionOutbox({
      connect: async () => ({ query: client.query.bind(client), release: () => undefined }),
    });
    assert.deepEqual(await reader.listUnfinishedPlans({ tenantId: owner.tenantId, limit: 1 }), [
      { id: '1', userId: owner.userId, event },
    ]);
    await client.query('COMMIT');
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
  assert.deepEqual(
    (
      await pool.query(
        'SELECT row_to_json(t) AS value FROM leaf_whatsapp.action_outbox t ORDER BY id',
      )
    ).rows,
    beforeRows,
  );
});

for (const [eventType, status] of [
  ['action_completed', 'completed'],
  ['action_failed', 'failed'],
  ['action_cancelled', 'cancelled'],
  ['action_unconfirmed', 'unconfirmed'],
  ['action_blocked', 'blocked'],
] as const) {
  test(`a same-owner same-attempt ${eventType} excludes its plan even after delivery`, async () => {
    const event = plan();
    await enqueue(event);
    await enqueue(outcome(event, eventType, status));
    await pool.query('UPDATE leaf_whatsapp.action_outbox SET delivered_at=clock_timestamp()');
    assert.deepEqual(await query(), []);
  });
}

test('awaiting approval, a start, and a report-only record do not impersonate a terminal outcome', async () => {
  const event = plan();
  await enqueue(event);
  await enqueue(outcome(event, 'action_blocked', 'awaiting_approval'));
  await enqueue(outcome(event, 'action_started', 'running'));
  await enqueue(
    outcome(event, 'report_recorded', 'reported', {
      reportedOutcome: 'completed',
      reportingStatus: 'reported',
    }),
  );
  assert.deepEqual(
    (await query()).map((row) => row.event),
    [event],
  );
});

test('same action IDs cannot let another tenant or owner conceal an unfinished plan', async () => {
  const event = plan();
  await enqueue(event);
  await enqueue(outcome(event, 'action_completed', 'completed'), {
    ...owner,
    tenantId: 'other-tenant',
  });
  await enqueue(outcome(event, 'action_completed', 'completed'), {
    ...owner,
    userId: 'other-owner',
  });
  assert.deepEqual(
    (await query()).map((row) => row.event),
    [event],
  );
});

test('a terminal attempt does not conceal a later retry plan of the same action', async () => {
  const event = plan();
  const retry = plan({ actionId: event.actionId, attempt: 2 });
  await enqueue(event);
  await enqueue(outcome(event, 'action_failed', 'failed'));
  await enqueue(retry);
  assert.deepEqual(
    (await query()).map((row) => row.event),
    [retry],
  );
});

test('bigserial cursors paginate exactly above Number.MAX_SAFE_INTEGER without returning non-plan rows', async () => {
  await pool.query(
    "SELECT setval(pg_get_serial_sequence('leaf_whatsapp.action_outbox','id'),$1,false)",
    ['9007199254740992'],
  );
  const first = plan(),
    second = plan(),
    third = plan();
  await enqueue(first);
  await enqueue(outcome(first, 'approval_recorded', 'planned'));
  await enqueue(second);
  await enqueue(third);
  const one = await query(undefined, 1);
  assert.equal(one[0].id, '9007199254740992');
  assert.deepEqual(
    one.map((row) => row.event),
    [first],
  );
  const next = await query(one[0].id, 1);
  assert.equal(next[0].id, '9007199254740994');
  assert.deepEqual(
    next.map((row) => row.event),
    [second],
  );
  assert.deepEqual(
    (await query(next[0].id, 1000)).map((row) => row.event),
    [third],
  );
  assert.deepEqual(await query('9223372036854775807'), []);
});

test('invalid input refuses before acquiring a database client', async () => {
  let acquisitions = 0;
  const reader = new WhatsAppActionOutbox({
    connect: async () => {
      acquisitions++;
      return pool.connect();
    },
  });
  for (const limit of [0, -1, 1.5, 1001, Number.NaN, Number.POSITIVE_INFINITY])
    await assert.rejects(reader.listUnfinishedPlans({ tenantId: owner.tenantId, limit }), {
      code: 'WHATSAPP_ACTION_OUTBOX_INPUT_INVALID',
    });
  for (const afterId of [
    '0',
    '-1',
    '01',
    '1;SELECT 1',
    '1.5',
    '9223372036854775808',
    '9'.repeat(1000),
  ])
    await assert.rejects(
      reader.listUnfinishedPlans({ tenantId: owner.tenantId, afterId, limit: 1 }),
      { code: 'WHATSAPP_ACTION_OUTBOX_INPUT_INVALID' },
    );
  for (const tenantId of ['', ' tenant', 'tenant ', 'tenant\0'])
    await assert.rejects(reader.listUnfinishedPlans({ tenantId, limit: 1 }), {
      code: 'WHATSAPP_ACTION_OUTBOX_INPUT_INVALID',
    });
  assert.equal(acquisitions, 0);
});

for (const [name, sql] of [
  ['source stream mismatch', "UPDATE leaf_whatsapp.action_outbox SET stream_key='wrong-source'"],
  ['event ID mismatch', "UPDATE leaf_whatsapp.action_outbox SET event_id='wrong-event'"],
  [
    'invalid schema',
    "UPDATE leaf_whatsapp.action_outbox SET payload=(payload::jsonb-'actorId')::text",
  ],
  ['noncanonical payload', "UPDATE leaf_whatsapp.action_outbox SET payload=' '||payload"],
] as const) {
  test(`a selected plan with ${name} fails closed`, async () => {
    await enqueue(plan());
    await pool.query(sql);
    await assert.rejects(query(), { code: 'WHATSAPP_ACTION_OUTBOX_RECORD_INVALID' });
  });
}

test('a genuine database lookup failure is not reported as an empty tenant', async () => {
  await pool.query('ALTER TABLE leaf_whatsapp.action_outbox RENAME TO synthetic_outbox_offline');
  try {
    await assert.rejects(query());
  } finally {
    await pool.query('ALTER TABLE leaf_whatsapp.synthetic_outbox_offline RENAME TO action_outbox');
  }
});

import { Pool } from 'pg';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, before, after, beforeEach } from 'node:test';
import type { ActionLogItem } from 'librechat-data-provider';
import { WhatsAppActionOutbox } from './whatsappActionOutbox';

// Deliberately requires the isolated Docker DNS identity; cannot point this suite at live storage.
const url = new URL(process.env.WHATSAPP_OUTBOX_TEST_URL ?? '');
if (url.hostname !== 'wa-outbox-postgres' || url.pathname !== '/wa_outbox_synthetic')
  throw new Error('OUTBOX_TEST_DATABASE_NOT_ISOLATED');
const pool = new Pool({ connectionString: url.toString(), max: 8 });
let outbox = new WhatsAppActionOutbox(pool);
const owner = { tenantId: 'synthetic-tenant', userId: '507f1f77bcf86cd799439011' };
const event = (overrides: Partial<ActionLogItem> = {}): ActionLogItem => ({
  eventId: randomUUID(),
  instructionId: 'persistent-human-1',
  actionId: randomUUID(),
  sourceKind: 'message',
  contentOrigin: 'persisted_user_message',
  conversationId: 'conversation-1',
  instructionMessageId: 'persistent-human-1',
  attempt: 0,
  eventType: 'instruction',
  actor: 'human',
  actorId: owner.userId,
  content: 'Exact synthetic instruction',
  sourceReference: 'message:persistent-human-1',
  status: 'received',
  createdAt: '2026-10-25T00:00:00.000Z',
  projectId: '764',
  ...overrides,
});
async function enqueue(item: ActionLogItem, scope = owner): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await outbox.enqueue(client, { ...scope, event: item });
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
const claim = (batchSize = 100) =>
  outbox.claim({ leaseToken: randomUUID(), batchSize, leaseMs: 10000 });
before(async () => {
  await outbox.bootstrap();
});
beforeEach(async () => {
  await pool.query('TRUNCATE leaf_whatsapp.action_outbox RESTART IDENTITY');
});
after(async () => {
  await pool.end();
});

test('stores exact source payload across a new store instance; get distinguishes scope and absence', async () => {
  const item = event();
  await enqueue(item);
  outbox = new WhatsAppActionOutbox(pool);
  assert.deepEqual(await outbox.get({ ...owner, eventId: item.eventId }), item);
  assert.equal(await outbox.get({ ...owner, tenantId: 'other', eventId: item.eventId }), null);
  assert.equal(await outbox.get({ ...owner, userId: 'other', eventId: item.eventId }), null);
  assert.equal(await outbox.get({ ...owner, eventId: randomUUID() }), null);
});
test('enqueue is part of the producer rollback, including its durable outcome', async () => {
  await pool.query('CREATE TABLE IF NOT EXISTS synthetic_outcomes (id text PRIMARY KEY)');
  await pool.query('TRUNCATE synthetic_outcomes');
  const item = event();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('INSERT INTO synthetic_outcomes VALUES ($1)', ['sent-receipt']);
    await outbox.enqueue(client, { ...owner, event: item });
    await client.query('ROLLBACK');
  } finally {
    client.release();
  }
  assert.equal(await outbox.get({ ...owner, eventId: item.eventId }), null);
  assert.equal(
    (await pool.query('SELECT count(*)::int AS n FROM synthetic_outcomes')).rows[0].n,
    0,
  );
});
test('a SQL failure after enqueue rolls back both outbox and producer outcome', async () => {
  const item = event();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('INSERT INTO synthetic_outcomes VALUES ($1)', ['sent-receipt']);
    await outbox.enqueue(client, { ...owner, event: item });
    await assert.rejects(client.query('SELECT 1/0'));
    await client.query('ROLLBACK');
  } finally {
    client.release();
  }
  assert.equal(await outbox.get({ ...owner, eventId: item.eventId }), null);
  assert.equal(
    (await pool.query('SELECT count(*)::int AS n FROM synthetic_outcomes')).rows[0].n,
    0,
  );
});
test('uncommitted producer blocks later same-source allocation but not unrelated sources', async () => {
  const first = event();
  const second = event();
  const client = await pool.connect();
  let later: Promise<void> | undefined;
  try {
    await client.query('BEGIN');
    await outbox.enqueue(client, { ...owner, event: first });
    later = enqueue(second);
    // A separate stream can commit and be delivered while this producer remains uncommitted.
    await enqueue(event({ conversationId: 'independent' }));
    const [other] = await claim();
    assert.equal(other.event.conversationId, 'independent');
    await outbox.ack(other.id, other.leaseToken);
    assert.equal(await outbox.get({ ...owner, eventId: second.eventId }), null);
    await client.query('COMMIT');
    await later;
    const [row] = await claim();
    assert.equal(row.event.eventId, first.eventId);
    await outbox.ack(row.id, row.leaseToken);
    assert.equal((await claim())[0].event.eventId, second.eventId);
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await later;
  }
});
test('concurrent identical enqueue is an exact no-op; altered same event ID fails without overwriting', async () => {
  const item = event();
  await Promise.all([enqueue(item), enqueue(item), enqueue(item)]);
  assert.equal(
    (await pool.query('SELECT count(*)::int AS n FROM leaf_whatsapp.action_outbox')).rows[0].n,
    1,
  );
  await assert.rejects(enqueue({ ...item, content: 'Changed original' }), {
    code: 'WHATSAPP_ACTION_OUTBOX_CONFLICT',
  });
  assert.deepEqual(await outbox.get({ ...owner, eventId: item.eventId }), item);
});
test('canonical object property order does not create an idempotency conflict', async () => {
  const item = event();
  await enqueue(item);
  await enqueue(Object.fromEntries(Object.entries(item).reverse()) as ActionLogItem);
  assert.equal((await claim()).length, 1);
});
test('same event ID is isolated across tenant and owner', async () => {
  const item = event();
  await enqueue(item);
  await enqueue(item, { ...owner, tenantId: 'other' });
  const otherOwner = '507f1f77bcf86cd799439012';
  await enqueue({ ...item, actorId: otherOwner }, { ...owner, userId: otherOwner });
  assert.equal((await claim()).length, 3);
});
test('same source instruction precedes different actions and terminal events, one per batch', async () => {
  const instruction = event();
  const running = event({
    eventType: 'action_started',
    actor: 'ai',
    actorId: 'agent',
    status: 'running',
    attempt: 1,
  });
  const completed = {
    ...running,
    eventId: randomUUID(),
    eventType: 'action_completed' as const,
    status: 'completed' as const,
    executionEvidence: 'Synthetic provider receipt',
  };
  await enqueue(instruction);
  await enqueue(running);
  await enqueue(completed);
  for (const expected of [instruction, running, completed]) {
    const rows = await claim();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].event.eventId, expected.eventId);
    await outbox.ack(rows[0].id, rows[0].leaseToken);
  }
  assert.equal((await claim()).length, 0);
});
test('parallel workers cannot claim same row; another stream is not blocked', async () => {
  await enqueue(event());
  await enqueue(event({ conversationId: 'conversation-2' }));
  const batches = await Promise.all([claim(1), claim(1), claim(1)]);
  const rows = batches.flat();
  assert.equal(rows.length, 2);
  assert.equal(new Set(rows.map((row) => row.id)).size, 2);
});
test('retry delays only its source and retains pending immutable payload', async () => {
  const first = event();
  await enqueue(first);
  await enqueue(event({ eventType: 'action_started', actor: 'ai', status: 'running', attempt: 1 }));
  const [row] = await claim();
  await outbox.retry(row.id, row.leaseToken, 'MONGO_UNAVAILABLE', 60000);
  await enqueue(event({ conversationId: 'other-conversation' }));
  const rows = await claim();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].event.conversationId, 'other-conversation');
  assert.deepEqual(await outbox.get({ ...owner, eventId: first.eventId }), first);
  const saved = (
    await pool.query(
      'SELECT last_error_code,delivered_at FROM leaf_whatsapp.action_outbox WHERE id=$1',
      [row.id],
    )
  ).rows[0];
  assert.equal(saved.last_error_code, 'MONGO_UNAVAILABLE');
  assert.equal(saved.delivered_at, null);
});
test('expired lease can be reclaimed after restart; old ack/retry cannot change the new lease', async () => {
  await enqueue(event());
  const [old] = await claim();
  await pool.query(
    "UPDATE leaf_whatsapp.action_outbox SET lease_until=clock_timestamp()-interval '1 second'",
  );
  outbox = new WhatsAppActionOutbox(pool);
  const [fresh] = await claim();
  assert.equal(fresh.id, old.id);
  assert.notEqual(fresh.leaseToken, old.leaseToken);
  await assert.rejects(outbox.ack(old.id, old.leaseToken), {
    code: 'WHATSAPP_ACTION_OUTBOX_LEASE_LOST',
  });
  await assert.rejects(outbox.retry(old.id, old.leaseToken, 'MONGO_UNAVAILABLE', 0), {
    code: 'WHATSAPP_ACTION_OUTBOX_LEASE_LOST',
  });
  await outbox.ack(fresh.id, fresh.leaseToken);
  assert.equal((await claim()).length, 0);
});
test('reusing a previously claimed UUID fails instead of allowing a stale ack', async () => {
  await enqueue(event());
  const [row] = await claim();
  await outbox.retry(row.id, row.leaseToken, 'MONGO_UNAVAILABLE', 0);
  await assert.rejects(outbox.claim({ leaseToken: row.leaseToken, batchSize: 1, leaseMs: 1000 }), {
    code: 'WHATSAPP_ACTION_OUTBOX_INPUT_INVALID',
  });
});
test('barrier concurrent claims reserve a fresh lease token atomically', async () => {
  await enqueue(event());
  await enqueue(event({ conversationId: 'independent' }));
  let arrivals = 0;
  let open: () => void = () => {
    throw new Error('BARRIER_NOT_INITIALIZED');
  };
  const barrier = new Promise<void>((resolve) => {
    open = resolve;
  });
  const concurrent = new WhatsAppActionOutbox({
    connect: async () => {
      const client = await pool.connect();
      return {
        release: (error) => client.release(error),
        query: async (sql, values) => {
          if (
            sql.includes('pg_advisory_xact_lock') &&
            String(values?.[0]).startsWith('leaf_whatsapp.action_outbox.lease:')
          ) {
            arrivals++;
            if (arrivals === 2) open();
            await barrier;
          }
          return client.query(sql, values);
        },
      };
    },
  });
  const input = { leaseToken: randomUUID(), batchSize: 1, leaseMs: 1000 };
  const outcomes = await Promise.allSettled([concurrent.claim(input), concurrent.claim(input)]);
  assert.equal(outcomes.filter((result) => result.status === 'fulfilled').length, 1);
  const rejected = outcomes.find((result) => result.status === 'rejected');
  assert.ok(rejected && rejected.status === 'rejected');
  assert.equal(rejected.reason.code, 'WHATSAPP_ACTION_OUTBOX_INPUT_INVALID');
});
test('invalid event, tenant, actor and timing inputs never enqueue or claim', async () => {
  await assert.rejects(enqueue(event({ content: '' })), {
    code: 'WHATSAPP_ACTION_OUTBOX_INPUT_INVALID',
  });
  await assert.rejects(enqueue(event({ actorId: 'someone-else' })), {
    code: 'WHATSAPP_ACTION_OUTBOX_INPUT_INVALID',
  });
  await assert.rejects(enqueue(event(), { ...owner, tenantId: '' }), {
    code: 'WHATSAPP_ACTION_OUTBOX_INPUT_INVALID',
  });
  await assert.rejects(outbox.claim({ leaseToken: randomUUID(), batchSize: 1001, leaseMs: 1000 }), {
    code: 'WHATSAPP_ACTION_OUTBOX_INPUT_INVALID',
  });
  assert.equal((await claim()).length, 0);
});
test('unsafe diagnostics cannot be persisted; ack/retry require a current live lease', async () => {
  await enqueue(event());
  const [row] = await claim();
  await assert.rejects(outbox.retry(row.id, row.leaseToken, 'Error: secret request payload', 0), {
    code: 'WHATSAPP_ACTION_OUTBOX_INPUT_INVALID',
  });
  await pool.query(
    "UPDATE leaf_whatsapp.action_outbox SET lease_until=clock_timestamp()-interval '1 second'",
  );
  await assert.rejects(outbox.ack(row.id, row.leaseToken), {
    code: 'WHATSAPP_ACTION_OUTBOX_LEASE_LOST',
  });
  await assert.rejects(outbox.retry(row.id, row.leaseToken, 'MONGO_UNAVAILABLE', 0), {
    code: 'WHATSAPP_ACTION_OUTBOX_LEASE_LOST',
  });
});
test('corrupt persisted payload fails closed without claiming or pretending delivery', async () => {
  await enqueue(event());
  await pool.query("UPDATE leaf_whatsapp.action_outbox SET payload='{}'");
  await assert.rejects(claim(), { code: 'WHATSAPP_ACTION_OUTBOX_RECORD_INVALID' });
  const row = (await pool.query('SELECT attempts,delivered_at FROM leaf_whatsapp.action_outbox'))
    .rows[0];
  assert.equal(row.attempts, 0);
  assert.equal(row.delivered_at, null);
});
test('database error propagates instead of looking like absence', async () => {
  const isolated = new Pool({ connectionString: url.toString() });
  await isolated.end();
  await assert.rejects(new WhatsAppActionOutbox(isolated).get({ ...owner, eventId: randomUUID() }));
});

import { Pool } from 'pg';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, before, beforeEach, after } from 'node:test';
import { actionLogItemSchema } from 'librechat-data-provider';
import type { ActionLogItem } from 'librechat-data-provider';
import type { WhatsAppActionOutboxPool } from './whatsappActionOutbox';
import { WhatsAppActionOutbox } from './whatsappActionOutbox';

const url = new URL(process.env.WHATSAPP_TERMINAL_RACE_TEST_URL ?? '');
if (url.hostname !== 'wa-terminal-race-postgres' || url.pathname !== '/wa_terminal_race_synthetic')
  throw new Error('TERMINAL_RACE_DATABASE_NOT_ISOLATED');
const pool = new Pool({ connectionString: url.toString(), max: 8 });
const outbox = new WhatsAppActionOutbox(pool);
const owner = { tenantId: 'synthetic-tenant', userId: 'synthetic-owner' };
type Outcome = 'completed' | 'failed' | 'blocked' | 'cancelled' | 'unconfirmed';
interface Pair {
  terminal: ActionLogItem;
  report: ActionLogItem;
}
let actionId: string;
const createdAt = '2026-10-25T00:00:00.000Z';
const kinds = {
  completed: 'action_completed',
  failed: 'action_failed',
  blocked: 'action_blocked',
  cancelled: 'action_cancelled',
  unconfirmed: 'action_unconfirmed',
} as const;
function event(
  eventType: ActionLogItem['eventType'],
  status: ActionLogItem['status'],
  attempt = 1,
  changes: Partial<ActionLogItem> = {},
): ActionLogItem {
  return actionLogItemSchema.parse({
    eventId: `${actionId}:${eventType}:${attempt}`,
    actionId,
    instructionId: 'human-1',
    sourceKind: 'message',
    contentOrigin: 'ai_draft',
    conversationId: 'conversation-1',
    instructionMessageId: 'human-1',
    attempt,
    eventType,
    actor: 'ai',
    actorId: 'synthetic-agent',
    sourceReference: 'message:human-1',
    status,
    createdAt,
    projectId: '764',
    groupId: '764',
    executionEvidence: 'Synthetic operation receipt',
    relatedObject: { type: 'agent_run', id: 'assistant:123' },
    ...changes,
  });
}
function pair(status: Outcome, attempt = 1): Pair {
  const terminal = event(kinds[status], status, attempt);
  const report = actionLogItemSchema.parse({
    ...event('report_recorded', 'reported', attempt, {
      reportedOutcome: status,
      reportingStatus: 'reported',
    }),
    eventId: `${actionId}:report:${status}:${attempt}`,
    reportedOutcome: status,
    reportingStatus: 'reported',
    executionEvidence: terminal.eventId,
    content: JSON.stringify({
      channel: 'action_log',
      terminalEventId: terminal.eventId,
      outcome: status,
      externalNotification: 'not_sent',
    }),
  });
  return { terminal, report };
}
const settle = (candidate: Pair, store = outbox, whenStarted?: Pair) =>
  store.settleAction({ ...owner, ...candidate, ...(whenStarted ? { whenStarted } : {}) });
async function history(): Promise<ActionLogItem[]> {
  const result = await pool.query<{ payload: string }>(
    "SELECT payload FROM leaf_whatsapp.action_outbox WHERE tenant_id=$1 AND user_id=$2 AND payload::jsonb->>'actionId'=$3 ORDER BY id",
    [owner.tenantId, owner.userId, actionId],
  );
  return result.rows.map((row) => actionLogItemSchema.parse(JSON.parse(row.payload)));
}
const definitive = (item: ActionLogItem) =>
  ['action_completed', 'action_failed', 'action_cancelled'].includes(item.eventType) ||
  (item.eventType === 'action_blocked' && item.status === 'blocked');
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function observed(notify: () => Promise<void> | void): WhatsAppActionOutbox {
  const connection: WhatsAppActionOutboxPool = {
    connect: async () => {
      const client = await pool.connect();
      return {
        release: (error) => client.release(error),
        query: async <Row extends object>(sql: string, values?: unknown[]) => {
          if (sql.includes('pg_advisory_xact_lock')) await notify();
          return client.query<Row>(sql, values);
        },
      };
    },
  };
  return new WhatsAppActionOutbox(connection);
}
before(async () => {
  await outbox.bootstrap();
  await pool.query('CREATE TABLE synthetic_sender_fences (action_id text PRIMARY KEY)');
});
beforeEach(async () => {
  await pool.query('TRUNCATE leaf_whatsapp.action_outbox,synthetic_sender_fences RESTART IDENTITY');
  actionId = randomUUID();
  await outbox.enqueueEvents({ ...owner, events: [event('action_planned', 'planned')] });
});
after(async () => {
  await pool.end();
});

test('barrier simultaneous cancellation and completion choose one definitive winner and one matching report', async () => {
  const gate = deferred();
  let arrivals = 0;
  const store = observed(async () => {
    if (++arrivals >= 2) gate.resolve();
    await gate.promise;
  });
  const [cancelled, completed] = await Promise.all([
    settle(pair('cancelled'), store),
    settle(pair('completed'), store),
  ]);
  assert.equal(cancelled.eventId, completed.eventId);
  const rows = await history();
  assert.equal(rows.filter(definitive).length, 1);
  const reports = rows.filter((row) => row.eventType === 'report_recorded');
  assert.equal(reports.length, 1);
  assert.equal(reports[0].reportedOutcome, completed.status);
});
test('a cancellation committed before read start prevents execution from starting', async () => {
  const cancelled = await settle(pair('cancelled'));
  await assert.rejects(
    outbox.enqueueEvents({ ...owner, events: [event('action_started', 'running')] }),
  );
  assert.equal((await history()).filter(definitive)[0].eventId, cancelled.eventId);
});
test('a started read may first be unconfirmed, then resolve to one completed definitive outcome', async () => {
  await outbox.enqueueEvents({ ...owner, events: [event('action_started', 'running')] });
  assert.equal(
    (await settle(pair('cancelled'), outbox, pair('unconfirmed'))).status,
    'unconfirmed',
  );
  assert.equal((await settle(pair('completed'))).status, 'completed');
  assert.equal((await settle(pair('cancelled'), outbox, pair('unconfirmed'))).status, 'completed');
  const rows = await history();
  assert.equal(rows.filter(definitive).length, 1);
  assert.equal(rows.filter((row) => row.eventType === 'action_unconfirmed').length, 1);
});
test('a pre-plan failure preserves a committed dispatch fence and leaves terminal selection to the sender', async () => {
  const started = event('action_started', 'running');
  await outbox.enqueueEvents({ ...owner, events: [started] });

  const result = await outbox.settleAction({
    ...owner,
    ...pair('cancelled'),
    preserveStarted: true,
  });

  assert.equal(result.eventId, started.eventId);
  const rows = await history();
  assert.equal(rows.filter(definitive).length, 0);
  assert.equal(rows.filter((row) => row.eventType === 'report_recorded').length, 0);
});
test('completion committed before cancellation remains authoritative with immutable receipt', async () => {
  const completed = await settle(pair('completed'));
  const winner = await settle(pair('cancelled'), outbox, pair('unconfirmed'));
  assert.deepEqual(winner, completed);
  assert.equal((await history()).filter(definitive).length, 1);
});
test('uncommitted send fence blocks cancellation until the fence and started event commit atomically', async () => {
  const client = await pool.connect();
  const arrived = deferred();
  let pending = true;
  const cancellation = observed(() => {
    arrived.resolve();
  });
  try {
    await client.query('BEGIN');
    await client.query('INSERT INTO synthetic_sender_fences VALUES ($1)', [actionId]);
    await outbox.enqueue(client, { ...owner, event: event('action_started', 'running') });
    const result = settle(pair('cancelled'), cancellation, pair('unconfirmed')).finally(() => {
      pending = false;
    });
    await arrived.promise;
    assert.equal(pending, true);
    await client.query('COMMIT');
    assert.equal((await result).status, 'unconfirmed');
    assert.equal(
      (await pool.query('SELECT count(*)::int AS n FROM synthetic_sender_fences')).rows[0].n,
      1,
    );
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
});
test('a cancellation holding the source lock makes a later sender fence roll back without dispatch', async () => {
  const client = await pool.connect();
  const arrived = deferred();
  let dispatches = 0;
  try {
    await client.query('BEGIN');
    const cancelled = pair('cancelled');
    await outbox.enqueue(client, { ...owner, event: cancelled.terminal });
    await outbox.enqueue(client, { ...owner, event: cancelled.report });
    const sender = async () => {
      const senderClient = await pool.connect();
      try {
        await senderClient.query('BEGIN');
        await senderClient.query('INSERT INTO synthetic_sender_fences VALUES ($1)', [actionId]);
        arrived.resolve();
        await outbox.enqueue(senderClient, { ...owner, event: event('action_started', 'running') });
        await senderClient.query('COMMIT');
        dispatches++;
      } catch (error) {
        await senderClient.query('ROLLBACK');
        throw error;
      } finally {
        senderClient.release();
      }
    };
    const result = sender();
    const rejected = assert.rejects(result);
    await arrived.promise;
    assert.equal(dispatches, 0);
    await client.query('COMMIT');
    await rejected;
    assert.equal(dispatches, 0);
    assert.equal(
      (await pool.query('SELECT count(*)::int AS n FROM synthetic_sender_fences')).rows[0].n,
      0,
    );
    assert.equal((await history()).filter(definitive).length, 1);
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
});
test('failure inserting the report rolls back the selected terminal as well', async () => {
  await pool.query(
    `CREATE OR REPLACE FUNCTION reject_synthetic_report() RETURNS trigger AS $$ BEGIN IF NEW.payload::jsonb->>'eventType'='report_recorded' THEN RAISE EXCEPTION 'SYNTHETIC_REPORT_WRITE_FAILURE'; END IF; RETURN NEW; END; $$ LANGUAGE plpgsql; CREATE TRIGGER reject_report BEFORE INSERT ON leaf_whatsapp.action_outbox FOR EACH ROW EXECUTE FUNCTION reject_synthetic_report();`,
  );
  try {
    await assert.rejects(settle(pair('completed')));
  } finally {
    await pool.query(
      'DROP TRIGGER reject_report ON leaf_whatsapp.action_outbox; DROP FUNCTION reject_synthetic_report()',
    );
  }
  const rows = await history();
  assert.equal(rows.filter(definitive).length, 0);
  assert.equal(rows.filter((row) => row.eventType === 'report_recorded').length, 0);
});
test('parallel direct terminal producers cannot enqueue two definitive outcomes for one attempt', async () => {
  const results = await Promise.allSettled([
    outbox.enqueueEvents({ ...owner, events: Object.values(pair('completed')) }),
    outbox.enqueueEvents({ ...owner, events: Object.values(pair('failed')) }),
  ]);
  assert.equal(results.filter((row) => row.status === 'fulfilled').length, 1);
  assert.equal(results.filter((row) => row.status === 'rejected').length, 1);
  assert.equal((await history()).filter(definitive).length, 1);
});
test('an earlier attempt terminal does not block a later attempt start or terminal', async () => {
  await settle(pair('failed', 1));
  await outbox.enqueueEvents({ ...owner, events: [event('action_started', 'running', 2)] });
  assert.equal((await settle(pair('completed', 2))).attempt, 2);
  const rows = await history();
  assert.equal(rows.filter((row) => definitive(row) && row.attempt === 1).length, 1);
  assert.equal(rows.filter((row) => definitive(row) && row.attempt === 2).length, 1);
});
test('invalid report outcome or attempt cannot create a terminal with a mismatched report', async () => {
  const completed = pair('completed');
  await assert.rejects(settle({ terminal: completed.terminal, report: pair('failed').report }));
  await assert.rejects(
    settle({ terminal: completed.terminal, report: { ...completed.report, attempt: 2 } }),
  );
  assert.equal((await history()).filter(definitive).length, 0);
});
test('unconfirmed retries reuse the immutable event time but changed evidence is a conflict', async () => {
  const original = pair('unconfirmed');
  await settle(original);
  const later = {
    terminal: { ...original.terminal, createdAt: '2026-10-25T01:00:00.000Z' },
    report: { ...original.report, createdAt: '2026-10-25T01:00:00.000Z' },
  };
  assert.deepEqual(await settle(later), original.terminal);
  await assert.rejects(
    settle({
      ...original,
      terminal: { ...original.terminal, executionEvidence: 'Changed receipt' },
    }),
  );
  assert.equal((await history()).filter((row) => row.eventType === 'action_unconfirmed').length, 1);
});

test('a reused action identity from another source cannot return the original source winner', async () => {
  await settle(pair('completed'));
  const other = pair('cancelled');
  const source = {
    conversationId: 'other-conversation',
    instructionMessageId: 'other-human',
    instructionId: 'other-human',
  };
  await assert.rejects(
    settle({ terminal: { ...other.terminal, ...source }, report: { ...other.report, ...source } }),
  );
  assert.equal((await history()).filter(definitive).length, 1);
});

test('barrier different sources reusing an action identity cannot each commit a terminal', async () => {
  await pool.query('TRUNCATE leaf_whatsapp.action_outbox RESTART IDENTITY');
  const gate = deferred();
  let arrivals = 0;
  const store = observed(async () => {
    if (++arrivals >= 2) gate.resolve();
    await gate.promise;
  });
  const original = pair('completed');
  const other = pair('cancelled');
  const source = {
    conversationId: 'other-conversation',
    instructionMessageId: 'other-human',
    instructionId: 'other-human',
    sourceReference: 'message:other-human',
  };
  const results = await Promise.allSettled([
    settle(original, store),
    settle(
      { terminal: { ...other.terminal, ...source }, report: { ...other.report, ...source } },
      store,
    ),
  ]);
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal(results.filter((result) => result.status === 'rejected').length, 1);
  assert.equal((await history()).filter(definitive).length, 1);
});

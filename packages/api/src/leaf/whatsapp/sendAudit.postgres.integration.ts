import { Pool } from 'pg';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, before, after, beforeEach } from 'node:test';
import { WhatsAppActionOutbox } from '@librechat/data-schemas';
import type { ActionLogItem, WhatsAppSendRequest } from 'librechat-data-provider';
import type { WhatsAppSendAudit, WhatsAppSendOutcomeAudit } from './sendAudit';
import type { WhatsAppSendProvider } from './sendProvider';
import type { WhatsAppBinding } from './types';
import { WhatsAppManualSend, WhatsAppSendNotDispatchedError } from './send';
import { FoundationError } from '../foundation/types';
import { WhatsAppStore } from './store';

const url = new URL(process.env.WHATSAPP_SEND_AUDIT_TEST_URL ?? '');
if (url.hostname !== 'wa-send-audit-postgres' || url.pathname !== '/wa_send_audit_synthetic')
  throw new Error('SEND_AUDIT_TEST_DATABASE_NOT_ISOLATED');
const pool = new Pool({ connectionString: url.toString(), max: 8 });
const outbox = new WhatsAppActionOutbox(pool);
const source = new WhatsAppStore(pool);
let binding: WhatsAppBinding;
let providerCalls = 0;
let dispatches = 0;
let mode: 'sent' | 'uncertain' | 'wrong_ack' | 'history_failed' = 'sent';
const provider: WhatsAppSendProvider = {
  prepare: async () => {},
  send: async (_binding, input, beforeDispatch) => {
    providerCalls++;
    await beforeDispatch();
    dispatches++;
    if (mode === 'uncertain') throw new Error('Synthetic transport lost acknowledgement');
    return {
      id: 'synthetic-provider-receipt',
      to: mode === 'wrong_ack' ? 'other' : input.chatId,
      providerHistory: mode === 'history_failed' ? 'failed' : 'stored',
    };
  },
};
const service = new WhatsAppManualSend(pool, provider);
const chatId = '60123456789@s.whatsapp.net';
const input = (): WhatsAppSendRequest => ({
  clientRequestId: randomUUID(),
  chatId,
  text: 'Exact synthetic send',
});
const authorize = async () => {};
const ready = async () => {};
function event(request: WhatsAppSendRequest, changes: Partial<ActionLogItem>): ActionLogItem {
  return {
    eventId: `${request.clientRequestId}:started`,
    actionId: `action:${request.clientRequestId}`,
    instructionId: request.clientRequestId,
    sourceKind: 'whatsapp_request',
    contentOrigin: 'manual_request',
    accountId: binding.accountId,
    clientRequestId: request.clientRequestId,
    attempt: 1,
    eventType: 'action_started',
    actor: 'ai',
    actorId: 'synthetic-agent',
    content: request.text,
    sourceReference: `request:${request.clientRequestId}`,
    status: 'running',
    createdAt: '2026-10-25T00:00:00.000Z',
    ...changes,
  };
}
function audit(
  request: WhatsAppSendRequest,
  outcomes: WhatsAppSendOutcomeAudit[] = [],
): WhatsAppSendAudit {
  return {
    onFence: async (client, fence) => {
      assert.equal(fence.clientRequestId, request.clientRequestId);
      assert.equal(fence.chatId, chatId);
      await outbox.enqueue(client, {
        tenantId: binding.tenantId,
        userId: binding.riverUserId,
        event: event(request, { createdAt: fence.startedAt }),
      });
    },
    onOutcome: async (client, outcome) => {
      outcomes.push(outcome);
      const eventType = {
        sent: 'action_completed',
        uncertain: 'action_unconfirmed',
        rejected: 'action_failed',
      } as const;
      const status = { sent: 'completed', uncertain: 'unconfirmed', rejected: 'failed' } as const;
      await outbox.enqueue(client, {
        tenantId: binding.tenantId,
        userId: binding.riverUserId,
        event: event(request, {
          eventId: `${request.clientRequestId}:outcome`,
          createdAt: outcome.recordedAt,
          eventType: eventType[outcome.state],
          status: status[outcome.state],
          executionEvidence: outcome.providerMessageId,
        }),
      });
    },
  };
}
async function row(request: WhatsAppSendRequest) {
  return (
    await pool.query('SELECT * FROM leaf_whatsapp.manual_sends WHERE client_request_id=$1', [
      request.clientRequestId,
    ])
  ).rows[0];
}
async function queued(request: WhatsAppSendRequest, phase = 'outcome') {
  return outbox.get({
    tenantId: binding.tenantId,
    userId: binding.riverUserId,
    eventId: `${request.clientRequestId}:${phase}`,
  });
}
before(async () => {
  await service.bootstrap();
  await outbox.bootstrap();
});
beforeEach(async () => {
  mode = 'sent';
  providerCalls = 0;
  dispatches = 0;
  await pool.query('TRUNCATE leaf_whatsapp.action_outbox');
  binding = {
    tenantId: 'synthetic-send-audit',
    riverUserId: 'synthetic-owner',
    accountId: randomUUID(),
    label: 'Synthetic',
    storePath: join(tmpdir(), `synthetic-source-${randomUUID()}`),
    timeZone: 'UTC',
  };
  await source.ensureAccount(binding, 'off');
  await source.capture(binding, binding.accountId, {
    sourceCursor: 1,
    removals: [],
    messages: [
      {
        id: 'synthetic-source-message',
        chatId,
        timestamp: '2026-10-25T00:00:00Z',
        fromMe: false,
        text: 'Synthetic source',
      },
    ],
  });
});
after(async () => {
  await pool.end();
});

test('fence and outcome persist real DB times with the real outbox; exact replay runs no callbacks or provider', async () => {
  const request = input();
  const outcomes: WhatsAppSendOutcomeAudit[] = [];
  const callbacks = audit(request, outcomes);
  const sent = await service.send(binding, request, authorize, ready, callbacks);
  assert.equal(sent.status, 'sent');
  assert.equal(providerCalls, 1);
  assert.equal(dispatches, 1);
  const stored = await row(request);
  const started = await queued(request, 'started');
  const completed = await queued(request);
  assert.equal(started?.createdAt, stored.started_at.toISOString());
  assert.equal(outcomes[0].acknowledgedAt, stored.acknowledged_at.toISOString());
  assert.equal(outcomes[0].providerMessageId, stored.provider_message_id);
  assert.equal(completed?.createdAt, outcomes[0].recordedAt);
  assert.ok(Date.parse(outcomes[0].recordedAt) >= stored.acknowledged_at.getTime());
  const replayAudit: WhatsAppSendAudit = {
    onFence: async () => {
      throw Error('replay fence');
    },
    onOutcome: async () => {
      throw Error('replay outcome');
    },
  };
  assert.deepEqual(
    await new WhatsAppManualSend(pool, provider).send(
      binding,
      request,
      authorize,
      ready,
      replayAudit,
    ),
    sent,
  );
  assert.equal(providerCalls, 1);
  assert.equal(outcomes.length, 1);
});
test('fence callback failure rolls back fence and queued event before any provider call', async () => {
  const request = input();
  const callbacks = audit(request);
  await assert.rejects(
    service.send(binding, request, authorize, ready, {
      ...callbacks,
      onFence: async (client, fence) => {
        await callbacks.onFence(client, fence);
        throw Error('Synthetic audit failure');
      },
    }),
  );
  assert.equal(await row(request), undefined);
  assert.equal(await queued(request, 'started'), null);
  assert.equal(providerCalls, 0);
  assert.equal(dispatches, 0);
});
test('sent outcome enqueue failure atomically rolls back receipt and event without allowing resend', async () => {
  const request = input();
  const callbacks = audit(request);
  const failure = await service
    .send(binding, request, authorize, ready, {
      ...callbacks,
      onOutcome: async (client, outcome) => {
        await callbacks.onOutcome(client, outcome);
        throw new WhatsAppSendNotDispatchedError('WHATSAPP_SEND_INPUT_INVALID');
      },
    })
    .then(
      () => null,
      (error: Error) => error,
    );
  assert.ok(failure instanceof FoundationError);
  assert.equal(failure.code, 'WHATSAPP_SEND_UNCERTAIN');
  assert.equal(failure instanceof WhatsAppSendNotDispatchedError, false);
  assert.equal((await row(request)).state, 'dispatching');
  assert.equal((await row(request)).provider_message_id, null);
  assert.equal(await queued(request), null);
  assert.ok(await queued(request, 'started'));
  await assert.rejects(service.send(binding, request, authorize, ready, callbacks), {
    code: 'WHATSAPP_SEND_IN_PROGRESS',
  });
  assert.equal(providerCalls, 1);
  assert.equal(dispatches, 1);
});
test('postdispatch rejection outcome is uncertain and its event is atomic', async () => {
  mode = 'uncertain';
  const request = input();
  await assert.rejects(service.send(binding, request, authorize, ready, audit(request)), {
    code: 'WHATSAPP_SEND_UNCERTAIN',
  });
  assert.equal((await row(request)).state, 'uncertain');
  assert.equal((await queued(request))?.status, 'unconfirmed');
  await assert.rejects(service.send(binding, request, authorize, ready, audit(request)), {
    code: 'WHATSAPP_SEND_UNCERTAIN',
  });
  assert.equal(dispatches, 1);
});
test('actual PostgreSQL outcome write failure is uncertain and cannot trigger another provider call', async () => {
  const request = input();
  await pool.query(`CREATE OR REPLACE FUNCTION leaf_whatsapp.synthetic_send_write_failure() RETURNS trigger AS $$
    BEGIN IF NEW.client_request_id='${request.clientRequestId}'::uuid AND NEW.state='sent' THEN
    RAISE EXCEPTION 'synthetic outcome write failure'; END IF; RETURN NEW; END; $$ LANGUAGE plpgsql;
    CREATE TRIGGER synthetic_send_write_failure BEFORE UPDATE ON leaf_whatsapp.manual_sends
    FOR EACH ROW EXECUTE FUNCTION leaf_whatsapp.synthetic_send_write_failure();`);
  try {
    await assert.rejects(service.send(binding, request, authorize, ready, audit(request)), {
      code: 'WHATSAPP_SEND_UNCERTAIN',
    });
    assert.equal((await row(request)).state, 'dispatching');
    assert.equal(await queued(request), null);
    await assert.rejects(service.send(binding, request, authorize, ready, audit(request)), {
      code: 'WHATSAPP_SEND_IN_PROGRESS',
    });
    assert.equal(dispatches, 1);
  } finally {
    await pool.query(
      'DROP TRIGGER synthetic_send_write_failure ON leaf_whatsapp.manual_sends; DROP FUNCTION leaf_whatsapp.synthetic_send_write_failure()',
    );
  }
});
test('a mismatched provider acknowledgement is unconfirmed rather than a fabricated sent receipt', async () => {
  mode = 'wrong_ack';
  const request = input();
  const outcomes: WhatsAppSendOutcomeAudit[] = [];
  await assert.rejects(service.send(binding, request, authorize, ready, audit(request, outcomes)), {
    code: 'WHATSAPP_SEND_UNCERTAIN',
  });
  assert.equal(outcomes[0].state, 'uncertain');
  assert.equal(outcomes[0].providerMessageId, undefined);
  assert.equal((await queued(request))?.status, 'unconfirmed');
  assert.equal(dispatches, 1);
});
test('uncertain outcome callback failure rolls back state and never invokes provider again', async () => {
  mode = 'uncertain';
  const request = input();
  const callbacks = audit(request);
  await assert.rejects(
    service.send(binding, request, authorize, ready, {
      ...callbacks,
      onOutcome: async (client, outcome) => {
        await callbacks.onOutcome(client, outcome);
        throw Error('Synthetic queue failure');
      },
    }),
    { code: 'WHATSAPP_SEND_UNCERTAIN' },
  );
  assert.equal((await row(request)).state, 'dispatching');
  assert.equal(await queued(request), null);
  await assert.rejects(service.send(binding, request, authorize, ready, callbacks));
  assert.equal(dispatches, 1);
});
test('known predispatch rejection persists rejected outcome without an external dispatch', async () => {
  const request = input();
  await assert.rejects(
    service.send(
      binding,
      request,
      authorize,
      async () => {
        throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
      },
      audit(request),
    ),
    { code: 'WHATSAPP_ACCOUNT_NOT_FOUND' },
  );
  assert.equal((await row(request)).state, 'rejected');
  assert.equal((await queued(request))?.status, 'failed');
  assert.equal(providerCalls, 0);
  assert.equal(dispatches, 0);
});
test('rejected outcome callback failure leaves the committed fence and no false terminal event', async () => {
  const request = input();
  const callbacks = audit(request);
  await assert.rejects(
    service.send(
      binding,
      request,
      authorize,
      async () => {
        throw Error('Synthetic not ready');
      },
      {
        ...callbacks,
        onOutcome: async (client, outcome) => {
          await callbacks.onOutcome(client, outcome);
          throw Error('Synthetic queue failure');
        },
      },
    ),
    { code: 'WHATSAPP_SEND_LEDGER_FAILED' },
  );
  assert.equal((await row(request)).state, 'dispatching');
  assert.equal(await queued(request), null);
  assert.equal(providerCalls, 0);
});
test('provider history failure still records a successful send receipt', async () => {
  mode = 'history_failed';
  const request = input();
  const outcomes: WhatsAppSendOutcomeAudit[] = [];
  const sent = await service.send(binding, request, authorize, ready, audit(request, outcomes));
  assert.equal(sent.status, 'sent');
  assert.equal(sent.providerHistory, 'failed');
  assert.equal(outcomes[0].state, 'sent');
  assert.equal(outcomes[0].providerHistory, 'failed');
  assert.equal((await queued(request))?.status, 'completed');
  assert.equal(dispatches, 1);
});
test('stale fence remains uncertain and never calls audit or provider on replay', async () => {
  const request = input();
  const callbacks = audit(request);
  await assert.rejects(
    service.send(binding, request, authorize, ready, {
      ...callbacks,
      onOutcome: async () => {
        throw Error('Synthetic queue failure');
      },
    }),
  );
  await pool.query(
    "UPDATE leaf_whatsapp.manual_sends SET started_at=clock_timestamp()-interval '5 minutes' WHERE client_request_id=$1",
    [request.clientRequestId],
  );
  await assert.rejects(service.send(binding, request, authorize, ready, callbacks), {
    code: 'WHATSAPP_SEND_UNCERTAIN',
  });
  assert.equal(dispatches, 1);
  assert.equal(await queued(request), null);
});
test('concurrent same request obtains exactly one fence/outcome and external dispatch', async () => {
  const request = input();
  const callbacks = audit(request);
  await Promise.allSettled([
    service.send(binding, request, authorize, ready, callbacks),
    service.send(binding, request, authorize, ready, callbacks),
  ]);
  assert.equal(dispatches, 1);
  assert.equal(providerCalls, 1);
  assert.equal((await row(request)).state, 'sent');
  assert.ok(await queued(request));
});
test('existing UI manual calls without audit preserve success and idempotency', async () => {
  const request = input();
  const first = await service.send(binding, request, authorize, ready);
  assert.deepEqual(await service.send(binding, request, authorize, ready), first);
  assert.equal(dispatches, 1);
  assert.equal(await queued(request), null);
});
test('postdispatch session revocation hides receipt; reauthorized replay returns sent without resending', async () => {
  const request = input();
  const callbacks = audit(request);
  await assert.rejects(
    service.send(
      binding,
      request,
      async () => {
        if (dispatches > 0) throw new FoundationError('SESSION_INVALID');
      },
      ready,
      callbacks,
    ),
    { code: 'SESSION_INVALID' },
  );
  assert.equal((await row(request)).state, 'sent');
  assert.equal((await queued(request))?.status, 'completed');
  await assert.rejects(
    service.send(
      binding,
      request,
      async () => {
        throw new FoundationError('SESSION_INVALID');
      },
      ready,
      callbacks,
    ),
    { code: 'SESSION_INVALID' },
  );
  assert.equal((await service.send(binding, request, authorize, ready, callbacks)).status, 'sent');
  assert.equal(providerCalls, 1);
  assert.equal(dispatches, 1);
});
test('approved-reply unique claim and exact text checks remain intact with audit', async () => {
  const request = input();
  const approvalId = randomUUID();
  await pool.query(
    `INSERT INTO leaf_whatsapp.approved_replies
    (tenant_id,river_user_id,account_id,approval_id,conversation_id,assistant_message_id,text,recipients,work_references,source_account_ref)
    VALUES ($1,$2,$3,$4,'synthetic-conversation','synthetic-assistant',$5,ARRAY[$6],'[]',$7)`,
    [
      binding.tenantId,
      binding.riverUserId,
      binding.accountId,
      approvalId,
      request.text,
      chatId,
      binding.storePath,
    ],
  );
  request.approvedReply = {
    approvalId,
    conversationId: 'synthetic-conversation',
    assistantMessageId: 'synthetic-assistant',
  };
  const changed = { ...request, clientRequestId: randomUUID(), text: 'Changed' };
  await assert.rejects(service.send(binding, changed, authorize, ready, audit(changed)), {
    code: 'WHATSAPP_APPROVAL_MISMATCH',
  });
  const duplicate = { ...request, clientRequestId: randomUUID() };
  await Promise.allSettled([
    service.send(binding, request, authorize, ready, audit(request)),
    service.send(binding, duplicate, authorize, ready, audit(duplicate)),
  ]);
  assert.equal(dispatches, 1);
  assert.equal(providerCalls, 1);
});

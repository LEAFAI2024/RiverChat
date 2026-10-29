import { Pool } from 'pg';
import express from 'express';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { test, before, after, beforeEach, afterEach, mock } from 'node:test';
import type { ActionLogItem } from 'librechat-data-provider';
import type { AddressInfo } from 'node:net';
import type { AssignedCompanyLineAction } from './assignedSend';
import type { WhatsAppSendProvider } from './sendProvider';
import type { WhatsAppSendAudit } from './sendAudit';
import type { WhatsAppBinding } from './types';
import { WhatsAppActionOutbox } from '../../../../data-schemas/src/methods/whatsappActionOutbox';
import { bootstrapWhatsAppCompanyLineSchema } from '../whatsapp-company-lines/postgres';
import { WhatsAppCompanyLineStore } from '../whatsapp-company-lines/store';
import { WhatsAppConnectionRegistry } from './connectionRegistry';
import { bootstrapSQL } from '../foundation/migration';
import { FoundationError } from '../foundation/types';
import { createWhatsAppRuntime } from './runtime';
import { WhatsAppManualSend } from './send';
import { WhatsAppStore } from './store';

const url = new URL(process.env.WHATSAPP_ASSIGNED_SEND_TEST_URL ?? '');
if (url.hostname !== 'wa-assigned-send-postgres' || url.pathname !== '/wa_assigned_send_synthetic')
  throw new Error('ASSIGNED_SEND_TEST_DATABASE_NOT_ISOLATED');
const pool = new Pool({ connectionString: url.toString(), max: 12 });
const store = new WhatsAppStore(pool);
const lines = new WhatsAppCompanyLineStore(pool);
const outbox = new WhatsAppActionOutbox(pool);
let runtime: ReturnType<typeof createWhatsAppRuntime>;
let tenantId: string, lineId: string, accountId: string;
let engine: WhatsAppBinding;
const actorId = 'synthetic-current-holder';
let activeActorId = actorId;
const groupId = '764';
const chatId = '60123456789@s.whatsapp.net';
let dispatched = 0;
let seenStorageOwner: string | undefined;
let failAfterDispatch = false;
let beforeProvider: (() => Promise<void>) | undefined;
let phoneCounter = 10000;
const provider: WhatsAppSendProvider = {
  prepare: async () => {},
  send: async (binding, input, beforeDispatch) => {
    if (beforeProvider) await beforeProvider();
    await beforeDispatch();
    dispatched++;
    seenStorageOwner = binding.riverUserId;
    if (failAfterDispatch) throw Error('Synthetic acknowledgement lost');
    return { id: 'synthetic-external-ack', to: input.chatId, providerHistory: 'stored' };
  },
};
const baseEnv = {
  LEAF_WHATSAPP_CONNECTIONS_ENABLED: 'true',
  LEAF_WHATSAPP_COMPANY_LINES_ENABLED: 'true',
  LEAF_WHATSAPP_MAX_RECEIVERS: '2',
  LEAF_WHATSAPP_EXECUTABLE_PATH: '/synthetic/wacli',
  LEAF_WHATSAPP_EXECUTABLE_SHA256: 'a'.repeat(64),
  LEAF_WHATSAPP_STORE_ROOT: '/tmp/synthetic-wa',
  LEAF_WHATSAPP_UPLOAD_ROOT: '/tmp/synthetic-wa-uploads',
};
async function createLine(assigned = true) {
  const id = randomUUID(),
    account = randomUUID();
  await lines.createLine({
    tenantId,
    lineId: id,
    displayName: 'Synthetic company number',
    createdByUserId: 'synthetic-admin',
  });
  const at = '2026-10-25T00:00:00.000Z';
  await lines.verifyIdentity(
    { tenantId, lineId: id },
    {
      verificationStatus: 'verified',
      tenantId,
      lineId: id,
      identityGeneration: 1,
      providerAccountReference: account,
      observedPhoneNumber: `+1202555${phoneCounter++}`,
      observedAt: at,
      sourceKind: 'synthetic-provider-observation',
      sourceReference: `synthetic:${id}`,
      verifiedAt: at,
      verifiedByUserId: 'synthetic-admin',
      verificationReference: `synthetic:${id}`,
    },
  );
  await pool.query(
    `INSERT INTO leaf_whatsapp_company.project_lines (tenant_id,group_id,line_id,enabled,is_default,revision)
    VALUES ($1,$2,$3,true,false,1)`,
    [tenantId, groupId, id],
  );
  await pool.query(
    `INSERT INTO leaf_whatsapp_company.number_user_assignments (tenant_id,line_id,user_id,revision)
    VALUES ($1,$2,$3,1)`,
    [tenantId, id, assigned ? actorId : 'synthetic-other-holder'],
  );
  await pool.query(
    `INSERT INTO leaf_whatsapp_company.line_policies
    (tenant_id,line_id,receiving_enabled,daily_summary_enabled,time_zone,revision,changed_by_user_id,changed_at)
    VALUES ($1,$2,true,false,'UTC',1,'synthetic-admin',clock_timestamp())`,
    [tenantId, id],
  );
  const binding = {
    tenantId,
    riverUserId: 'synthetic-original-engine-owner',
    accountId: account,
    label: 'Synthetic engine',
    storePath: join('/tmp/synthetic-wa', account),
    timeZone: 'UTC',
  };
  await mkdir(binding.storePath, { recursive: true, mode: 0o700 });
  await writeFile(join(binding.storePath, 'wacli.db'), 'synthetic');
  await store.ensureAccount(binding, 'off');
  await store.claimSource(binding, account, join(binding.storePath, 'wacli.db'));
  await store.capture(binding, account, {
    sourceCursor: 1,
    removals: [],
    messages: [
      {
        id: 'synthetic-source',
        chatId,
        timestamp: at,
        fromMe: false,
        text: 'Synthetic received message',
      },
    ],
  });
  await pool.query(
    `INSERT INTO leaf_whatsapp.connections
    (account_id,tenant_id,river_user_id,label,store_path,time_zone,registered,authenticated,desired_running,phase,lease_token,lease_until)
    VALUES ($1,$2,$3,$4,$5,'UTC',true,true,true,'connected',$6,clock_timestamp()+interval '1 hour')`,
    [account, tenantId, binding.riverUserId, binding.label, binding.storePath, randomUUID()],
  );
  await pool.query(
    `INSERT INTO leaf_whatsapp_company.chats
      (tenant_id,line_id,identity_generation,chat_id,title,is_group)
     VALUES ($1,$2,1,$3,'Synthetic conversation',false)`,
    [tenantId, id, chatId],
  );
  return { id, account, binding };
}
function command(changes: Partial<AssignedCompanyLineAction> = {}): AssignedCompanyLineAction {
  const requestId = randomUUID();
  const event = (phase: string, at: string): ActionLogItem => ({
    eventId: `${requestId}:${phase}`,
    actionId: `action:${requestId}`,
    instructionId: requestId,
    sourceKind: 'whatsapp_request',
    contentOrigin: 'manual_request',
    accountId,
    clientRequestId: requestId,
    attempt: 1,
    eventType:
      phase === 'fence'
        ? 'action_started'
        : phase === 'sent'
          ? 'action_completed'
          : phase === 'uncertain'
            ? 'action_unconfirmed'
            : 'action_failed',
    actor: 'ai',
    actorId: 'synthetic-agent',
    sourceReference: `request:${requestId}`,
    projectId: groupId,
    status:
      phase === 'fence'
        ? 'running'
        : phase === 'sent'
          ? 'completed'
          : phase === 'uncertain'
            ? 'unconfirmed'
            : 'failed',
    executionEvidence: phase === 'sent' ? 'synthetic-external-ack' : undefined,
    createdAt: at,
  });
  const audit: WhatsAppSendAudit = {
    onFence: async (client, value) =>
      outbox.enqueue(client, { tenantId, userId: actorId, event: event('fence', value.startedAt) }),
    onOutcome: async (client, value) =>
      outbox.enqueue(client, {
        tenantId,
        userId: actorId,
        event: event(value.state, value.recordedAt),
      }),
  };
  return {
    actor: { tenantId, riverUserId: actorId },
    groupId,
    accountId,
    chatId,
    text: 'Synthetic assigned AI send',
    clientRequestId: requestId,
    audit,
    authorizeWrite: async (client) => {
      const current = await client.query(
        `SELECT 1 FROM leaf_foundation.memberships WHERE tenant_id=$1 AND river_user_id=$2
        AND group_id=$3 AND revoked_at IS NULL`,
        [tenantId, actorId, groupId],
      );
      if (current.rowCount !== 1) throw new FoundationError('GROUP_NOT_AUTHORIZED');
    },
    ...changes,
  };
}
before(async () => {
  await mkdir('/tmp/synthetic-wa-uploads', { recursive: true, mode: 0o700 });
  await pool.query(bootstrapSQL);
  await bootstrapWhatsAppCompanyLineSchema(pool);
  await new WhatsAppManualSend(pool, provider).bootstrap();
  await new WhatsAppConnectionRegistry(pool, '/tmp/synthetic-wa', pool).bootstrap();
  await outbox.bootstrap();
});
beforeEach(async () => {
  tenantId = randomUUID();
  activeActorId = actorId;
  dispatched = 0;
  seenStorageOwner = undefined;
  failAfterDispatch = false;
  beforeProvider = undefined;
  await pool.query(
    `INSERT INTO leaf_foundation.identities (tenant_id,river_user_id,leaf_user_id,email,name,verified_at)
    VALUES ($1,$2,'synthetic-leaf','synthetic@example.invalid','Synthetic holder',clock_timestamp());`,
    [tenantId, actorId],
  );
  await pool.query(
    `INSERT INTO leaf_foundation.memberships (tenant_id,river_user_id,group_id,name,roles,verified_at)
    VALUES ($1,$2,$3,'Synthetic Project','[]',clock_timestamp())`,
    [tenantId, actorId, groupId],
  );
  const created = await createLine();
  lineId = created.id;
  accountId = created.account;
  engine = created.binding;
  runtime = createWhatsAppRuntime({
    pool,
    env: baseEnv,
    publicOrigin: 'http://synthetic.test',
    requireAuth: (_req, _res, next) => next(),
    context: async () => ({ tenantId, riverUserId: activeActorId }),
    authorizeWrite: async () => {},
    reportFailure: () => {},
    findNativeUser: async () => null,
    detectUploadType: async () => undefined,
    sendProvider: provider,
  });
});
afterEach(async () => {
  mock.restoreAll();
  await runtime.stop();
});
after(async () => {
  await pool.end();
});

test('new holder sends through actual runtime using original engine storage and true actor audit', async () => {
  const input = command();
  const result = await runtime.sendAssignedCompanyLineAction(input);
  assert.equal(result.status, 'sent');
  assert.equal(dispatched, 1);
  assert.equal(seenStorageOwner, engine.riverUserId);
  assert.equal('delivered' in result, false);
  const ledger = (
    await pool.query(
      'SELECT river_user_id FROM leaf_whatsapp.manual_sends WHERE client_request_id=$1',
      [input.clientRequestId],
    )
  ).rows[0];
  assert.equal(ledger.river_user_id, engine.riverUserId);
  assert.ok(
    await outbox.get({ tenantId, userId: actorId, eventId: `${input.clientRequestId}:sent` }),
  );
  assert.equal(
    await outbox.get({
      tenantId,
      userId: engine.riverUserId,
      eventId: `${input.clientRequestId}:sent`,
    }),
    null,
  );
});

test('manual HTTP send uses the assigned holder while preserving the engine owner', async () => {
  const app = express().use(express.json()).use(runtime.router);
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>((resolve) => {
      if (server.listening) resolve();
      else server.once('listening', resolve);
    });
    const address = server.address() as AddressInfo;
    const clientRequestId = randomUUID();
    const response = await fetch(`http://127.0.0.1:${address.port}/accounts/${accountId}/send`, {
      method: 'POST',
      headers: { origin: 'http://synthetic.test', 'content-type': 'application/json' },
      body: JSON.stringify({ clientRequestId, chatId, text: 'Synthetic manual send' }),
    });
    const body = (await response.json()) as { status?: string; error_code?: string };
    assert.equal(response.status, 200, body.error_code);
    assert.equal(body.status, 'sent');
    assert.equal(dispatched, 1);
    assert.equal(seenStorageOwner, engine.riverUserId);
    const result = await pool.query<{ river_user_id: string; actor_user_id: string }>(
      `SELECT river_user_id,actor_user_id FROM leaf_whatsapp.manual_sends
       WHERE tenant_id=$1 AND account_id=$2 AND client_request_id=$3`,
      [tenantId, accountId, clientRequestId],
    );
    assert.equal(result.rows.length, 1);
    assert.equal(result.rows[0].river_user_id, engine.riverUserId);
    assert.equal(result.rows[0].actor_user_id, actorId);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test('manual HTTP send rejects a number assigned to another user before dispatch', async () => {
  const other = await createLine(false);
  const app = express().use(express.json()).use(runtime.router);
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>((resolve) => {
      if (server.listening) resolve();
      else server.once('listening', resolve);
    });
    const address = server.address() as AddressInfo;
    const response = await fetch(
      `http://127.0.0.1:${address.port}/accounts/${other.account}/send`,
      {
        method: 'POST',
        headers: { origin: 'http://synthetic.test', 'content-type': 'application/json' },
        body: JSON.stringify({
          clientRequestId: randomUUID(),
          chatId,
          text: 'Synthetic manual send',
        }),
      },
    );
    const body = (await response.json()) as { error_code?: string };
    assert.equal(body.error_code, 'WHATSAPP_ACCOUNT_NOT_FOUND');
    assert.notEqual(response.status, 200);
    assert.equal(dispatched, 0);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test('handover does not expose the previous holder request ID or repeat an uncertain send', async () => {
  const app = express().use(express.json()).use(runtime.router);
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>((resolve) => {
      if (server.listening) resolve();
      else server.once('listening', resolve);
    });
    const address = server.address() as AddressInfo;
    const url = `http://127.0.0.1:${address.port}/accounts/${accountId}`;
    const priorId = randomUUID();
    const send = (id: string) =>
      fetch(`${url}/send?sendRecovery=prior-request-id-v1`, {
        method: 'POST',
        headers: { origin: 'http://synthetic.test', 'content-type': 'application/json' },
        body: JSON.stringify({ clientRequestId: id, chatId, text: 'Synthetic uncertain send' }),
      });
    failAfterDispatch = true;
    const original = await send(priorId);
    assert.notEqual(original.status, 200);
    assert.equal(dispatched, 1);
    const replay = await send(priorId);
    const replayBody = (await replay.json()) as { error_code?: string };
    assert.equal(replayBody.error_code, 'WHATSAPP_SEND_UNCERTAIN');
    assert.equal(dispatched, 1);
    const sameHolderDuplicate = await send(randomUUID());
    const sameHolderBody = (await sameHolderDuplicate.json()) as {
      error_code?: string;
      client_request_id?: string;
    };
    assert.equal(sameHolderBody.error_code, 'WHATSAPP_SEND_DUPLICATE_UNCERTAIN');
    assert.equal(sameHolderBody.client_request_id, priorId);
    assert.equal(dispatched, 1);
    await pool.query(
      'UPDATE leaf_whatsapp_company.number_user_assignments SET user_id=$3 WHERE tenant_id=$1 AND line_id=$2',
      [tenantId, lineId, 'synthetic-next-holder'],
    );
    activeActorId = 'synthetic-next-holder';
    const status = await fetch(`${url}/sends/${priorId}`);
    assert.notEqual(status.status, 200);
    const statusBody = (await status.json()) as { error_code?: string };
    assert.equal(statusBody.error_code, 'WHATSAPP_SEND_NOT_FOUND');
    const duplicate = await send(randomUUID());
    const body = (await duplicate.json()) as { error_code?: string; client_request_id?: string };
    assert.equal(body.error_code, 'WHATSAPP_SEND_DUPLICATE_UNCERTAIN');
    assert.equal(body.client_request_id, undefined);
    assert.equal(dispatched, 1);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

for (const scenario of ['missing-chat', 'wrong-source', 'stopped-connection'] as const) {
  test(`manual HTTP send refuses ${scenario} before provider dispatch`, async () => {
    if (scenario === 'missing-chat') {
      await pool.query(
        'DELETE FROM leaf_whatsapp_company.chats WHERE tenant_id=$1 AND line_id=$2',
        [tenantId, lineId],
      );
    } else if (scenario === 'wrong-source') {
      await pool.query(
        'UPDATE leaf_whatsapp.accounts SET canonical_source_ref=$3 WHERE tenant_id=$1 AND account_id=$2',
        [tenantId, accountId, `/tmp/synthetic-wa/${accountId}/wrong-source.db`],
      );
    } else {
      await pool.query(
        'UPDATE leaf_whatsapp.connections SET desired_running=false WHERE account_id=$1',
        [accountId],
      );
    }
    const app = express().use(express.json()).use(runtime.router);
    const server = app.listen(0, '127.0.0.1');
    try {
      await new Promise<void>((resolve) => {
        if (server.listening) resolve();
        else server.once('listening', resolve);
      });
      const address = server.address() as AddressInfo;
      const response = await fetch(`http://127.0.0.1:${address.port}/accounts/${accountId}/send`, {
        method: 'POST',
        headers: { origin: 'http://synthetic.test', 'content-type': 'application/json' },
        body: JSON.stringify({
          clientRequestId: randomUUID(),
          chatId,
          text: 'Synthetic manual send',
        }),
      });
      const body = (await response.json()) as { error_code?: string };
      assert.notEqual(response.status, 200);
      assert.ok(body.error_code);
      assert.equal(dispatched, 0);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });
}
test('a company line assigned to another holder is inaccessible even inside the same Project', async () => {
  const other = await createLine(false);
  await assert.rejects(
    runtime.sendAssignedCompanyLineAction(command({ accountId: other.account })),
    { code: 'WHATSAPP_ACCOUNT_NOT_FOUND' },
  );
  assert.equal(dispatched, 0);
});
test('changing the Group cannot borrow the holder assignment from a different Project', async () => {
  await assert.rejects(runtime.sendAssignedCompanyLineAction(command({ groupId: '765' })), {
    code: 'WHATSAPP_ACCOUNT_NOT_FOUND',
  });
  assert.equal(dispatched, 0);
});
test('disabled receiving policy blocks admission', async () => {
  await pool.query(
    'UPDATE leaf_whatsapp_company.line_policies SET receiving_enabled=false WHERE tenant_id=$1 AND line_id=$2',
    [tenantId, lineId],
  );
  await assert.rejects(runtime.sendAssignedCompanyLineAction(command()), {
    code: 'WHATSAPP_COMPANY_RECEIVING_DISABLED',
  });
  assert.equal(dispatched, 0);
});
test('missing policy is reported as missing, rather than inventing a disabled policy', async () => {
  await pool.query(
    'DELETE FROM leaf_whatsapp_company.line_policies WHERE tenant_id=$1 AND line_id=$2',
    [tenantId, lineId],
  );
  await assert.rejects(runtime.sendAssignedCompanyLineAction(command()), {
    code: 'WHATSAPP_COMPANY_POLICY_REQUIRED',
  });
  assert.equal(dispatched, 0);
});
test('holder revocation inside provider preparation is rechecked before dispatch', async () => {
  beforeProvider = async () => {
    await pool.query(
      'UPDATE leaf_whatsapp_company.number_user_assignments SET user_id=NULL WHERE tenant_id=$1 AND line_id=$2',
      [tenantId, lineId],
    );
  };
  await assert.rejects(runtime.sendAssignedCompanyLineAction(command()), {
    code: 'WHATSAPP_ACCOUNT_NOT_FOUND',
  });
  assert.equal(dispatched, 0);
});
test('bridge membership revocation inside provider preparation is rechecked before dispatch', async () => {
  beforeProvider = async () => {
    await pool.query(
      'UPDATE leaf_foundation.memberships SET revoked_at=clock_timestamp() WHERE tenant_id=$1',
      [tenantId],
    );
  };
  await assert.rejects(runtime.sendAssignedCompanyLineAction(command()), {
    code: 'GROUP_NOT_AUTHORIZED',
  });
  assert.equal(dispatched, 0);
});
test('receive policy revocation inside provider preparation is rechecked before dispatch', async () => {
  beforeProvider = async () => {
    await pool.query(
      'UPDATE leaf_whatsapp_company.line_policies SET receiving_enabled=false WHERE tenant_id=$1 AND line_id=$2',
      [tenantId, lineId],
    );
  };
  await assert.rejects(runtime.sendAssignedCompanyLineAction(command()), {
    code: 'WHATSAPP_COMPANY_RECEIVING_DISABLED',
  });
  assert.equal(dispatched, 0);
});
test('actual stopped engine registry blocks native dispatch', async () => {
  await pool.query(
    'UPDATE leaf_whatsapp.connections SET desired_running=false WHERE account_id=$1',
    [accountId],
  );
  await assert.rejects(runtime.sendAssignedCompanyLineAction(command()), {
    code: 'WHATSAPP_CONNECTION_NOT_READY',
  });
  assert.equal(dispatched, 0);
});
test('a disconnected company identity is not accepted even while its engine registry is connected', async () => {
  await pool.query(
    "UPDATE leaf_whatsapp_company.identity_generations SET lifecycle='disconnected' WHERE tenant_id=$1 AND line_id=$2",
    [tenantId, lineId],
  );
  await assert.rejects(runtime.sendAssignedCompanyLineAction(command()), {
    code: 'WHATSAPP_ACCOUNT_NOT_FOUND',
  });
  assert.equal(dispatched, 0);
});
test('a moved engine source path during provider preparation cannot redirect the pending action', async () => {
  beforeProvider = async () => {
    await pool.query('UPDATE leaf_whatsapp.connections SET store_path=$2 WHERE account_id=$1', [
      accountId,
      join('/tmp/synthetic-wa-moved', accountId),
    ]);
  };
  await assert.rejects(runtime.sendAssignedCompanyLineAction(command()), {
    code: 'WHATSAPP_ACCOUNT_NOT_FOUND',
  });
  assert.equal(dispatched, 0);
});
test('uncertain external result is never retried under the same request', async () => {
  const input = command();
  failAfterDispatch = true;
  await assert.rejects(runtime.sendAssignedCompanyLineAction(input), {
    code: 'WHATSAPP_SEND_UNCERTAIN',
  });
  await assert.rejects(runtime.sendAssignedCompanyLineAction(input), {
    code: 'WHATSAPP_SEND_UNCERTAIN',
  });
  assert.equal(dispatched, 1);
});
test('HTTP approval history and assigned send reuse the same service bootstrap promise', async () => {
  const bootstrap = mock.method(WhatsAppManualSend.prototype, 'bootstrap');
  const app = express();
  app.use(runtime.router);
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>((resolve) => {
      if (server.listening) resolve();
      else server.once('listening', resolve);
    });
    const address = server.address() as AddressInfo;
    assert.equal((await fetch(`http://127.0.0.1:${address.port}/approved-replies`)).status, 200);
    assert.equal((await runtime.sendAssignedCompanyLineAction(command())).status, 'sent');
    assert.equal(bootstrap.mock.callCount(), 1);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});
test('HTTP/model JSON cannot supply server audit capability', async () => {
  const app = express();
  app.use(express.json());
  app.use(runtime.router);
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>((resolve) => {
      if (server.listening) resolve();
      else server.once('listening', resolve);
    });
    const address = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${address.port}/accounts/${accountId}/send`, {
      method: 'POST',
      headers: { origin: 'http://synthetic.test', 'content-type': 'application/json' },
      body: JSON.stringify({
        clientRequestId: randomUUID(),
        chatId,
        text: 'Synthetic',
        audit: { onFence: 'approve' },
      }),
    });
    assert.equal(response.status, 400);
    assert.equal(dispatched, 0);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

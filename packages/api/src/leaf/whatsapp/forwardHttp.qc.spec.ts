import { Pool } from 'pg';
import express from 'express';
import request from 'supertest';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PassThrough } from 'node:stream';
import childProcess from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import type { PoolClient } from 'pg';
import type {
  ChildProcessWithoutNullStreams,
  ExecFileException,
  ExecFileOptions,
} from 'node:child_process';
import type { WhatsAppSendRequest, WhatsAppMessage } from 'librechat-data-provider';
import type { WhatsAppConnectionConfig } from './connectionProcess';
import type { WhatsAppBinding } from './types';
import { WhatsAppConnectionRegistry } from './connectionRegistry';
import { createWhatsAppSendProvider } from './sendProvider';
import { createWhatsAppSendRouter } from './sendHttp';
import { canonicalWhatsAppSource } from './bindings';
import { WhatsAppConnections } from './connection';
import { FoundationError } from '../foundation/types';
import { WhatsAppManualSend } from './send';
import { WhatsAppStore } from './store';
import { readWhatsAppForwardSource } from './forward';
import * as receiver from './connectionProcess';

function barrier() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
}

function syntheticChild(): ChildProcessWithoutNullStreams {
  const child = new childProcess.ChildProcess();
  Object.assign(child, {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
  return child as ChildProcessWithoutNullStreams;
}

const integration = process.env.LEAF_WHATSAPP_PG_TEST === '1' ? describe : describe.skip;

integration('independent HTTP forward QC through the actual paused gate and ledger', () => {
  const database = {
    host: '127.0.0.1',
    port: 55439,
    database: 'leaf_foundation_test',
    user: 'leaf_test',
    password: process.env.LEAF_WHATSAPP_QC_PG_PASSWORD,
    connectionTimeoutMillis: 2000,
    query_timeout: 3000,
  };
  const pool = new Pool({ ...database, max: 8 });
  const receiverPool = new Pool({ ...database, max: 2 });
  const origin = 'http://localhost:33090';
  const sourceChat = '60111@s.whatsapp.net';
  const targetChat = '60122@s.whatsapp.net';
  let verified = false;
  let directory: string;
  let binding: WhatsAppBinding;
  let previewFingerprint: string;
  let registry: WhatsAppConnectionRegistry;
  let connections: WhatsAppConnections;
  let config: WhatsAppConnectionConfig;
  let children: ChildProcessWithoutNullStreams[];
  let connected: ReturnType<typeof barrier> | undefined;
  let requestValid: boolean;
  let backgroundValid: boolean;
  let sendUncertain: boolean;
  let failResume: boolean;
  let dispatches: number;
  let gateCalls: number;
  let gateAuthorizeClient: PoolClient | undefined;
  let authorizeHook: ((client: PoolClient) => Promise<void>) | undefined;
  let nativeHook: (() => Promise<void>) | undefined;
  let stopping: ReturnType<WhatsAppConnections['disconnect']> | undefined;
  const failures: string[] = [];

  const authorize = async (client: PoolClient) => {
    await client.query('SELECT 1');
  };
  const input = (): WhatsAppSendRequest => ({
    chatId: targetChat,
    text: '',
    clientRequestId: randomUUID(),
    forward: { chatId: sourceChat, messageId: 'original', confirmed: true, previewFingerprint },
  });
  const confirmReceiver = async () => {
    connected = barrier();
    children[children.length - 1].stderr.emit(
      'data',
      Buffer.from('{"event":"connected","ts":1}\n'),
    );
    await connected.wait;
    await new Promise<void>((resolve) => setImmediate(resolve));
    await connections.assertReady(binding);
  };
  const waitUntilStopped = async () => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (!(await registry.get(binding))?.state.desiredRunning) return;
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    throw new Error('DURABLE_STOP_NOT_OBSERVED');
  };
  const makeApp = (withGateway = true) =>
    express()
      .use(express.json())
      .use(
        createWhatsAppSendRouter({
          pool,
          publicOrigin: origin,
          provider: createWhatsAppSendProvider(config),
          requireAuth: (_req, _res, next) => next(),
          context: async (req) => {
            if (!requestValid) throw new FoundationError('SESSION_INVALID');
            return req.get('x-qc-owner') === 'other'
              ? { ...binding, riverUserId: 'other-owner' }
              : binding;
          },
          authorizeWrite: async (_req, _owner, client) => {
            if (authorizeHook) await authorizeHook(client);
            if (!requestValid) throw new FoundationError('SESSION_INVALID');
          },
          resolveBinding: async (_owner, id) => {
            if (id !== binding.accountId) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
            return binding;
          },
          assertReady: (account) => connections.assertReady(account),
          ...(withGateway
            ? {
                withForward: ((account, check, run) => {
                  gateCalls++;
                  return connections.withForward(
                    account,
                    async (client) => {
                      gateAuthorizeClient = client;
                      await check(client);
                    },
                    run,
                  );
                }) satisfies NonNullable<
                  Parameters<typeof createWhatsAppSendRouter>[0]['withForward']
                >,
              }
            : {}),
          reportFailure: (code) => failures.push(code),
        }),
      );
  const post = (command: WhatsAppSendRequest, withGateway = true) =>
    request(makeApp(withGateway))
      .post(`/accounts/${binding.accountId}/send`)
      .set('Origin', origin)
      .send(command);
  const status = (command: WhatsAppSendRequest) =>
    request(makeApp()).get(`/accounts/${binding.accountId}/sends/${command.clientRequestId}`);
  const ledger = async (command: WhatsAppSendRequest) =>
    pool.query<{ state: string; provider_message_id: string | null }>(
      `SELECT state,provider_message_id FROM leaf_whatsapp.manual_sends
       WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 AND client_request_id=$4`,
      [binding.tenantId, binding.riverUserId, binding.accountId, command.clientRequestId],
    );

  const terminateGateConnection = async () => {
    const client = gateAuthorizeClient;
    if (!verified || !client) throw new Error('VERIFIED_SCOPED_GATE_CLIENT_REQUIRED');
    const identity = await client.query<{ pid: number; database: string; role: string }>(
      'SELECT pg_backend_pid() AS pid,current_database() AS database,current_user AS role',
    );
    const target = identity.rows[0];
    if (
      !Number.isInteger(target?.pid) ||
      target.database !== database.database ||
      target.role !== database.user
    )
      throw new Error('QC_TERMINATION_TARGET_INVALID');
    const errors: Error[] = [];
    const lost = barrier();
    client.on('error', (error: Error) => {
      errors.push(error);
      lost.release();
    });
    const release = jest.spyOn(client, 'release');
    const terminated = await pool.query<{ stopped: boolean }>(
      'SELECT pg_terminate_backend($1) AS stopped',
      [target.pid],
    );
    expect(terminated.rows[0]?.stopped).toBe(true);
    await lost.wait;
    return { errors, release };
  };

  const assertReplayDidNotPauseOrDispatch = () => {
    expect(gateCalls).toBe(1);
    expect(dispatches).toBe(1);
    expect(children).toHaveLength(2);
  };

  beforeAll(async () => {
    if (!database.password) throw new Error('EXPLICIT_ISOLATED_QC_PASSWORD_REQUIRED');
    const target = await pool.query<{ database: string; role: string }>(
      'SELECT current_database() AS database,current_user AS role',
    );
    if (target.rows[0]?.database !== database.database || target.rows[0]?.role !== database.user)
      throw new Error('QC_REQUIRES_ISOLATED_DATABASE');
    verified = true;
    await new WhatsAppConnectionRegistry(pool, tmpdir(), receiverPool).bootstrap();
    await new WhatsAppManualSend(
      pool,
      createWhatsAppSendProvider({
        executablePath: join(tmpdir(), 'not-executed'),
        executableSha256: '0'.repeat(64),
      }),
    ).bootstrap();
  });

  beforeEach(async () => {
    if (!verified) throw new Error('QC_DATABASE_NOT_VERIFIED');
    directory = await mkdtemp(join(await realpath(tmpdir()), 'wa-fwd-http-qc-'));
    const storePath = join(directory, 'store');
    await mkdir(storePath);
    const executablePath = join(directory, 'native-boundary-fixture');
    const executableBytes = 'Synthetic pinned process boundary; never executed';
    await writeFile(executablePath, executableBytes);
    config = {
      executablePath,
      executableSha256: createHash('sha256').update(executableBytes).digest('hex'),
      storeRoot: directory,
      maxReceivers: 2,
    };
    binding = {
      tenantId: `forward-http-qc-${randomUUID()}`,
      riverUserId: 'synthetic-owner',
      accountId: randomUUID(),
      label: 'Independent HTTP QC',
      storePath,
      timeZone: 'Asia/Singapore',
    };
    const sqlite = new DatabaseSync(join(storePath, 'wacli.db'));
    try {
      sqlite.exec(`CREATE TABLE messages (
        chat_jid TEXT,msg_id TEXT,sender_jid TEXT,from_me INTEGER,text TEXT,display_text TEXT,
        media_type TEXT,media_caption TEXT,filename TEXT,mime_type TEXT,direct_path TEXT,
        media_key BLOB,file_sha256 BLOB,file_enc_sha256 BLOB,file_length INTEGER,
        reaction_to_id TEXT,forwarding_score INTEGER NOT NULL DEFAULT 0,
        deleted_at INTEGER,payload_purged_at INTEGER,revoked INTEGER NOT NULL DEFAULT 0,
        deleted_for_me INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE message_payload_purges (chat_jid TEXT,msg_id TEXT);`);
      sqlite
        .prepare(
          `INSERT INTO messages (chat_jid,msg_id,sender_jid,from_me,text,display_text)
        VALUES (?,?,?,0,?,?)`,
        )
        .run(sourceChat, 'original', sourceChat, 'Original source text', 'Original source text');
    } finally {
      sqlite.close();
    }
    const message: WhatsAppMessage = {
      id: 'original',
      chatId: sourceChat,
      senderId: sourceChat,
      timestamp: '2026-10-07T00:00:00Z',
      fromMe: false,
      text: 'Original source text',
    };
    previewFingerprint = readWhatsAppForwardSource(
      binding,
      { chatId: sourceChat, messageId: 'original' },
      message,
    ).fingerprint;
    const store = new WhatsAppStore(pool);
    await store.ensureAccount(binding, 'off');
    await store.claimSource(binding, binding.accountId, canonicalWhatsAppSource(binding));
    await store.capture(binding, binding.accountId, {
      sourceCursor: 1,
      removals: [],
      messages: [message, { ...message, id: 'target-existing', chatId: targetChat }],
    });
    requestValid = true;
    backgroundValid = true;
    sendUncertain = false;
    failResume = false;
    dispatches = 0;
    gateCalls = 0;
    gateAuthorizeClient = undefined;
    authorizeHook = undefined;
    nativeHook = undefined;
    stopping = undefined;
    failures.length = 0;
    children = [];
    jest.spyOn(receiver, 'spawnWhatsAppReceiver').mockImplementation(() => {
      const child = syntheticChild();
      children.push(child);
      return child;
    });
    jest.spyOn(receiver, 'stopWhatsAppReceiver').mockImplementation(async (child) => {
      Object.assign(child, { exitCode: 0 });
      child.emit('close', 0, null);
    });
    const pinnedPrefix = join(tmpdir(), 'leaf-whatsapp-exec-');
    const implementation = (
      file: string,
      args: string[],
      _options: ExecFileOptions,
      callback: (error: ExecFileException | null, stdout: string, stderr: string) => void,
    ) => {
      if (basename(file) !== basename(executablePath) || !file.startsWith(pinnedPrefix))
        throw new Error('ONLY_SYNTHETIC_NATIVE_BOUNDARY_ALLOWED');
      const complete = async () => {
        if (args[0] === '--version') {
          callback(null, 'wacli 0.20.0\n', '');
          return;
        }
        if (args.includes('auth') && args.includes('status')) {
          callback(
            null,
            JSON.stringify({
              success: true,
              data: { authenticated: true, linked_jid: sourceChat },
            }),
            '',
          );
          return;
        }
        dispatches++;
        if (nativeHook) await nativeHook();
        if (failResume) backgroundValid = false;
        if (sendUncertain) {
          callback(new Error('Synthetic native boundary timeout'), '', '');
          return;
        }
        callback(
          null,
          JSON.stringify({
            success: true,
            error: null,
            data: args.includes('forward')
              ? { forwarded: true, source: 'original', id: 'synthetic-native-ack', to: targetChat }
              : { sent: true, id: 'synthetic-native-ack', to: targetChat },
          }),
          '',
        );
      };
      void complete().catch((error: Error) => callback(error, '', ''));
      return new childProcess.ChildProcess();
    };
    jest
      .spyOn(childProcess, 'execFile')
      .mockImplementation(implementation as typeof childProcess.execFile);
    registry = new WhatsAppConnectionRegistry(pool, directory, receiverPool);
    const observe = registry.observe.bind(registry);
    jest.spyOn(registry, 'observe').mockImplementation(async (...args) => {
      await observe(...args);
      if (args[3] === 'connected') connected?.release();
    });
    connections = new WhatsAppConnections(
      {
        pool,
        receiverPool,
        config,
        operatorBindings: () => [binding],
        authorizeBackground: async (_binding, client) => {
          if (!backgroundValid) throw new FoundationError('WHATSAPP_OWNER_UNAVAILABLE');
          await client.query('SELECT 1');
        },
        capture: async () => undefined,
        reportFailure: (code) => failures.push(code),
      },
      registry,
    );
    await connections.connect(binding, binding.accountId, authorize);
    await confirmReceiver();
  });

  afterEach(async () => {
    try {
      if (connections) await connections.shutdown();
      if (stopping) await stopping;
      if (binding) {
        if (!/^forward-http-qc-[0-9a-f-]{36}$/.test(binding.tenantId))
          throw new Error('QC_CLEANUP_SCOPE_INVALID');
        await pool.query('DELETE FROM leaf_whatsapp.accounts WHERE tenant_id=$1', [
          binding.tenantId,
        ]);
        await pool.query('DELETE FROM leaf_whatsapp.connections WHERE tenant_id=$1', [
          binding.tenantId,
        ]);
      }
      if (directory) {
        if (!directory.startsWith(join(await realpath(tmpdir()), 'wa-fwd-http-qc-')))
          throw new Error('QC_TEMP_CLEANUP_SCOPE_INVALID');
        await rm(directory, { recursive: true, force: true });
      }
    } finally {
      jest.restoreAllMocks();
    }
  });
  afterAll(async () => {
    await Promise.all([pool.end(), receiverPool.end()]);
  });

  test('forward uses the actual paused gate; confirmed-receiver replay does not dispatch twice', async () => {
    const command = input();
    const accepted = await post(command).expect(200);
    expect(accepted.body.status).toBe('sent');
    expect(dispatches).toBe(1);
    expect(gateCalls).toBe(1);
    expect(children).toHaveLength(2);
    expect((await registry.get(binding))?.state.verifiedConnected).toBe(false);
    await confirmReceiver();
    const replay = await post(command).expect(200);
    expect(replay.body).toEqual(accepted.body);
    expect(dispatches).toBe(1);
    expect((await ledger(command)).rows[0]).toMatchObject({
      state: 'sent',
      provider_message_id: 'synthetic-native-ack',
    });
  });

  test('known sent replay must not require a newly resumed receiver to become connected', async () => {
    const command = input();
    const accepted = await post(command).expect(200);
    expect((await registry.get(binding))?.state.verifiedConnected).toBe(false);
    const replay = await post(command).expect(200);
    expect(replay.body).toEqual(accepted.body);
    expect(dispatches).toBe(1);
  });

  test('missing gateway is 503 before any provider, pause, or dispatch ledger', async () => {
    const command = input();
    const denied = await post(command, false).expect(503);
    expect(denied.body).toMatchObject({
      success: false,
      error_code: 'WHATSAPP_FORWARD_OPERATION_NOT_CONFIGURED',
      retry_allowed: true,
      write_allowed: false,
    });
    expect(dispatches).toBe(0);
    expect(children).toHaveLength(1);
    expect((await ledger(command)).rowCount).toBe(0);
  });

  test('ordinary text send does not enter or pause the forward gate', async () => {
    const command = {
      chatId: targetChat,
      text: 'Synthetic ordinary message',
      clientRequestId: randomUUID(),
    };
    await post(command).expect(200);
    expect(gateCalls).toBe(0);
    expect(children).toHaveLength(1);
    expect(receiver.stopWhatsAppReceiver).not.toHaveBeenCalled();
    expect(dispatches).toBe(1);
  });

  test('wrong origin and owner do not pause or write a forward ledger', async () => {
    const command = input();
    await request(makeApp())
      .post(`/accounts/${binding.accountId}/send`)
      .set('Origin', 'https://other.invalid')
      .send(command)
      .expect(403);
    await request(makeApp())
      .post(`/accounts/${binding.accountId}/send`)
      .set('Origin', origin)
      .set('x-qc-owner', 'other')
      .send(command)
      .expect(404);
    expect(gateCalls).toBe(0);
    expect(children).toHaveLength(1);
    expect(dispatches).toBe(0);
    expect((await ledger(command)).rowCount).toBe(0);
  });

  test('request auth revoked after pause prevents ledger and native dispatch, not consented reception', async () => {
    authorizeHook = async (client) => {
      if ((await registry.get(binding, client))?.state.phase === 'stopped') {
        requestValid = false;
        throw new FoundationError('SESSION_INVALID');
      }
    };
    const command = input();
    const denied = await post(command).expect(401);
    expect(denied.body.error_code).toBe('SESSION_INVALID');
    expect(dispatches).toBe(0);
    expect((await ledger(command)).rowCount).toBe(0);
    expect(children).toHaveLength(2);
  });

  test('Stop during final ledger authorization must prevent native dispatch', async () => {
    const command = input();
    let stopRequested = false;
    authorizeHook = async (client) => {
      if (
        !stopRequested &&
        client !== gateAuthorizeClient &&
        (await ledger(command)).rows[0]?.state === 'dispatching'
      ) {
        stopRequested = true;
        stopping = connections.disconnect(binding, binding.accountId, authorize);
        await waitUntilStopped();
      }
    };
    const response = await post(command);
    expect(stopRequested).toBe(true);
    expect({
      dispatches,
      httpStatus: response.status,
      ledgerState: (await ledger(command)).rows[0]?.state,
      desiredRunning: (await registry.get(binding))?.state.desiredRunning,
    }).toEqual({ dispatches: 0, httpStatus: 409, ledgerState: 'rejected', desiredRunning: false });
    expect(children).toHaveLength(1);
  });

  test('Stop after native dispatch preserves the ACK without resurrecting reception', async () => {
    nativeHook = async () => {
      stopping = connections.disconnect(binding, binding.accountId, authorize);
      await waitUntilStopped();
    };
    const command = input();
    await post(command).expect(200);
    if (!stopping) throw new Error('STOP_REQUEST_REQUIRED');
    await stopping;
    expect((await ledger(command)).rows[0].state).toBe('sent');
    expect(children).toHaveLength(1);
    expect((await registry.get(binding))?.state.desiredRunning).toBe(false);
  });

  test('uncertain dispatch remains locked against confirmed-receiver replay', async () => {
    sendUncertain = true;
    const command = input();
    const uncertain = await post(command).expect(409);
    expect(uncertain.body).toMatchObject({
      error_code: 'WHATSAPP_SEND_UNCERTAIN',
      manual_review_required: true,
    });
    await confirmReceiver();
    const replay = await post(command).expect(409);
    expect(replay.body.error_code).toBe('WHATSAPP_SEND_UNCERTAIN');
    expect(dispatches).toBe(1);
    expect((await ledger(command)).rows[0].state).toBe('uncertain');
  });

  test('uncertain send plus failed resume must retain HTTP manual-review classification', async () => {
    sendUncertain = true;
    failResume = true;
    const command = input();
    const response = await post(command);
    const retained = await status(command).expect(200);
    expect(retained.body.status).toBe('uncertain');
    expect(dispatches).toBe(1);
    expect(children).toHaveLength(1);
    expect(response.body).toMatchObject({
      error_code: 'WHATSAPP_SEND_UNCERTAIN',
      manual_review_required: true,
    });
    expect(response.status).toBe(409);
    expect(failures).toEqual(
      expect.arrayContaining(['WHATSAPP_OWNER_UNAVAILABLE', 'WHATSAPP_SEND_UNCERTAIN']),
    );
    expect(
      failures.every((code) =>
        [
          'WHATSAPP_RECOVERY_CLAIM_FAILED',
          'WHATSAPP_OWNER_UNAVAILABLE',
          'WHATSAPP_SEND_UNCERTAIN',
        ].includes(code),
      ),
    ).toBe(true);
  });

  test('QC evidence: resume failure does not erase a confirmed ACK from the durable status endpoint', async () => {
    failResume = true;
    const command = input();
    const response = await post(command);
    expect(response.body).toMatchObject({
      success: false,
      error_code: 'WHATSAPP_OWNER_UNAVAILABLE',
    });
    const retained = await status(command).expect(200);
    expect(retained.body).toMatchObject({
      status: 'sent',
      providerMessageId: 'synthetic-native-ack',
    });
    expect(dispatches).toBe(1);
    expect(children).toHaveLength(1);
  });

  test('uncertain send plus real PG unlock failure retains HTTP manual-review classification', async () => {
    const command = input();
    sendUncertain = true;
    let terminated: Awaited<ReturnType<typeof terminateGateConnection>> | undefined;
    nativeHook = async () => {
      terminated = await terminateGateConnection();
    };
    const response = await post(command);
    if (!terminated) throw new Error('SCOPED_GATE_TERMINATION_REQUIRED');
    expect(terminated.errors.length).toBeGreaterThanOrEqual(1);
    expect(terminated.release).toHaveBeenCalledTimes(1);
    expect(terminated.release).toHaveBeenCalledWith(true);
    expect((await ledger(command)).rows[0].state).toBe('uncertain');
    expect(dispatches).toBe(1);
    expect(response.body).toMatchObject({
      success: false,
      error_code: 'WHATSAPP_SEND_UNCERTAIN',
      write_allowed: false,
      manual_review_required: true,
    });
    expect(response.status).toBe(409);
    expect(failures).toEqual(['WHATSAPP_CONNECTION_UNLOCK_FAILED', 'WHATSAPP_SEND_UNCERTAIN']);
    const replay = await post(command).expect(409);
    expect(replay.body).toMatchObject({
      error_code: 'WHATSAPP_SEND_UNCERTAIN',
      manual_review_required: true,
    });
    assertReplayDidNotPauseOrDispatch();
    await confirmReceiver();
  });

  test('confirmed ACK plus real PG unlock failure rejects the request and preserves durable receipt', async () => {
    const command = input();
    let terminated: Awaited<ReturnType<typeof terminateGateConnection>> | undefined;
    nativeHook = async () => {
      terminated = await terminateGateConnection();
    };
    const response = await post(command);
    if (!terminated) throw new Error('SCOPED_GATE_TERMINATION_REQUIRED');
    expect(terminated.errors.length).toBeGreaterThanOrEqual(1);
    expect(terminated.release).toHaveBeenCalledTimes(1);
    expect(terminated.release).toHaveBeenCalledWith(true);
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.body).toMatchObject({
      success: false,
      error_code: 'WHATSAPP_CONNECTION_UNLOCK_FAILED',
      write_allowed: false,
    });
    expect(failures).toEqual(['WHATSAPP_CONNECTION_UNLOCK_FAILED']);
    expect((await status(command).expect(200)).body).toMatchObject({
      status: 'sent',
      providerMessageId: 'synthetic-native-ack',
    });
    const replay = await post(command).expect(200);
    expect(replay.body.status).toBe('sent');
    assertReplayDidNotPauseOrDispatch();
    await confirmReceiver();
  });

  test('sent receipt rejects changed hash and target before pause', async () => {
    const command = input();
    if (!command.forward) throw new Error('FORWARD_SOURCE_REQUIRED');
    const accepted = await post(command).expect(200);
    for (const changed of [
      { ...command, forward: { ...command.forward, messageId: 'changed-source' } },
      { ...command, chatId: '60999@s.whatsapp.net' },
    ]) {
      const denied = await post(changed).expect(409);
      expect(denied.body.error_code).toBe('WHATSAPP_SEND_IDEMPOTENCY_CONFLICT');
      expect(denied.body).not.toHaveProperty('providerMessageId');
    }
    assertReplayDidNotPauseOrDispatch();
    expect((await status(command).expect(200)).body).toEqual(accepted.body);
  });

  test('sent receipt rejects first transaction authorization before pause', async () => {
    const command = input();
    await post(command).expect(200);
    let checks = 0;
    authorizeHook = async () => {
      checks++;
      throw new FoundationError('SESSION_INVALID');
    };
    const denied = await post(command).expect(401);
    expect(denied.body.error_code).toBe('SESSION_INVALID');
    expect(denied.body).not.toHaveProperty('providerMessageId');
    expect(checks).toBe(1);
    assertReplayDidNotPauseOrDispatch();
    expect((await ledger(command)).rows[0].state).toBe('sent');
  });

  test('sent receipt rejects authorization after receipt read before pause', async () => {
    const command = input();
    await post(command).expect(200);
    let checks = 0;
    authorizeHook = async () => {
      checks++;
      if (checks === 2) throw new FoundationError('SESSION_INVALID');
    };
    const denied = await post(command).expect(401);
    expect(denied.body.error_code).toBe('SESSION_INVALID');
    expect(denied.body).not.toHaveProperty('providerMessageId');
    expect(checks).toBe(2);
    assertReplayDidNotPauseOrDispatch();
    expect((await ledger(command)).rows[0].state).toBe('sent');
  });

  test('sent receipt rejects wrong owner before pause', async () => {
    const command = input();
    await post(command).expect(200);
    const denied = await post(command).set('x-qc-owner', 'other').expect(404);
    expect(denied.body.error_code).toBe('WHATSAPP_ACCOUNT_NOT_FOUND');
    expect(denied.body).not.toHaveProperty('providerMessageId');
    assertReplayDidNotPauseOrDispatch();
  });

  test('sent receipt rejects changed current source binding before pause', async () => {
    const command = input();
    await post(command).expect(200);
    const changed = await pool.query(
      'UPDATE leaf_whatsapp.accounts SET source_account_ref=$4 WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3',
      [binding.tenantId, binding.riverUserId, binding.accountId, join(directory, 'changed-source')],
    );
    expect(changed.rowCount).toBe(1);
    const denied = await post(command).expect(404);
    expect(denied.body.error_code).toBe('WHATSAPP_ACCOUNT_NOT_FOUND');
    expect(denied.body).not.toHaveProperty('providerMessageId');
    assertReplayDidNotPauseOrDispatch();
  });

  test('missing gateway still rejects an existing sent receipt before pause', async () => {
    const command = input();
    await post(command).expect(200);
    const denied = await post(command, false).expect(503);
    expect(denied.body.error_code).toBe('WHATSAPP_FORWARD_OPERATION_NOT_CONFIGURED');
    expect(denied.body).not.toHaveProperty('providerMessageId');
    assertReplayDidNotPauseOrDispatch();
    expect((await ledger(command)).rows[0].state).toBe('sent');
  });

  test('uncertain receipt blocks replay without receiver confirmation or extra pause', async () => {
    const command = input();
    sendUncertain = true;
    await post(command).expect(409);
    expect((await registry.get(binding))?.state.verifiedConnected).toBe(false);
    const denied = await post(command).expect(409);
    expect(denied.body).toMatchObject({
      error_code: 'WHATSAPP_SEND_UNCERTAIN',
      manual_review_required: true,
    });
    expect(denied.body).not.toHaveProperty('providerMessageId');
    assertReplayDidNotPauseOrDispatch();
    expect((await ledger(command)).rows[0].state).toBe('uncertain');
  });
});

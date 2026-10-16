import { Pool } from 'pg';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { PassThrough } from 'node:stream';
import { ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type { PoolClient } from 'pg';
import type { WhatsAppBinding } from './types';
import { WhatsAppConnectionRegistry } from './connectionRegistry';
import { WhatsAppConnections } from './connection';
import { FoundationError } from '../foundation/types';
import { WhatsAppSendNotDispatchedError } from './send';
import * as receiver from './connectionProcess';

function barrier() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
}

function syntheticChild(): ChildProcessWithoutNullStreams {
  const child = new ChildProcess();
  Object.assign(child, {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
  return child as ChildProcessWithoutNullStreams;
}

const integration = process.env.LEAF_WHATSAPP_PG_TEST === '1' ? describe : describe.skip;

integration('independent forward lifecycle QC with real isolated PostgreSQL', () => {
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
  const replicaPool = new Pool({ ...database, max: 2 });
  let verified = false;
  let directory: string;
  let canonicalStore: string;
  let binding: WhatsAppBinding;
  let currentBinding: WhatsAppBinding;
  let registry: WhatsAppConnectionRegistry;
  let connections: WhatsAppConnections;
  let requestValid: boolean;
  let backgroundValid: boolean;
  let requestHook: ((client: PoolClient) => Promise<void>) | undefined;
  let children: ChildProcessWithoutNullStreams[];
  const failures: string[] = [];

  const authorize = async (client: PoolClient) => {
    if (!requestValid) throw new FoundationError('SESSION_INVALID');
    await client.query('SELECT 1');
    if (requestHook) await requestHook(client);
    if (!requestValid) throw new FoundationError('SESSION_INVALID');
  };

  const connect = async () => {
    const observed = barrier();
    const observe = registry.observe.bind(registry);
    jest.spyOn(registry, 'observe').mockImplementation(async (...args) => {
      await observe(...args);
      if (args[3] === 'connected') observed.release();
    });
    await connections.connect(binding, binding.accountId, authorize);
    children[0].stderr.emit('data', Buffer.from('{"event":"connected","ts":1}\n'));
    await observed.wait;
    await new Promise<void>((resolve) => setImmediate(resolve));
    await connections.assertReady(binding);
  };

  const storeLock = (path: string) =>
    JSON.stringify([
      'leaf_whatsapp.receiver',
      process.platform === 'win32' ? path.toLowerCase() : path,
    ]);

  const assertLocksReleased = async () => {
    const client = await replicaPool.connect();
    try {
      for (const path of new Set([binding.storePath, canonicalStore])) {
        const key = storeLock(path);
        const result = await client.query<{ locked: boolean }>(
          'SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked',
          [key],
        );
        expect(result.rows[0].locked).toBe(true);
        if (result.rows[0].locked)
          await client.query('SELECT pg_advisory_unlock(hashtextextended($1,0))', [key]);
      }
    } finally {
      client.release(true);
    }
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
  });

  beforeEach(async () => {
    if (!verified) throw new Error('QC_DATABASE_NOT_VERIFIED');
    directory = await mkdtemp(join(await realpath(tmpdir()), 'wa-forward-qc-'));
    canonicalStore = join(directory, 'store');
    await mkdir(canonicalStore);
    const executablePath = join(directory, 'native-boundary-fixture');
    const executableBytes = 'Synthetic pinned process boundary; never executed';
    await writeFile(executablePath, executableBytes);
    binding = {
      tenantId: `forward-connection-qc-${randomUUID()}`,
      riverUserId: 'synthetic-owner',
      accountId: randomUUID(),
      label: 'Independent QC',
      storePath: `${canonicalStore}${sep}.`,
      timeZone: 'Asia/Singapore',
    };
    currentBinding = binding;
    requestValid = true;
    backgroundValid = true;
    requestHook = undefined;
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
    registry = new WhatsAppConnectionRegistry(pool, directory, receiverPool);
    connections = new WhatsAppConnections(
      {
        pool,
        receiverPool,
        config: {
          executablePath,
          executableSha256: createHash('sha256').update(executableBytes).digest('hex'),
          storeRoot: directory,
          maxReceivers: 2,
        },
        operatorBindings: () => [currentBinding],
        authorizeBackground: async (_binding, client) => {
          if (!backgroundValid) throw new FoundationError('WHATSAPP_OWNER_UNAVAILABLE');
          await client.query('SELECT 1');
        },
        capture: async () => undefined,
        reportFailure: (code) => failures.push(code),
      },
      registry,
    );
    await registry.enable(binding, authorize);
  });

  afterEach(async () => {
    try {
      if (connections) await connections.shutdown();
      if (binding) {
        if (!/^forward-connection-qc-[0-9a-f-]{36}$/.test(binding.tenantId))
          throw new Error('QC_CLEANUP_SCOPE_INVALID');
        await pool.query('DELETE FROM leaf_whatsapp.connections WHERE tenant_id=$1', [
          binding.tenantId,
        ]);
      }
      if (directory) {
        if (!directory.startsWith(join(await realpath(tmpdir()), 'wa-forward-qc-')))
          throw new Error('QC_TEMP_CLEANUP_SCOPE_INVALID');
        await rm(directory, { recursive: true, force: true });
      }
    } finally {
      jest.restoreAllMocks();
    }
  });

  afterAll(async () => {
    await Promise.all([pool.end(), receiverPool.end(), replicaPool.end()]);
  });

  test('pause is genuine, raw and canonical store locks exclude another worker, readiness retires', async () => {
    await connect();
    let retainedCheck: (() => Promise<void>) | undefined;
    await connections.withForward(binding, authorize, async (ready) => {
      retainedCheck = ready;
      expect(children[0].exitCode).toBe(0);
      expect((await registry.get(binding))?.state).toMatchObject({
        phase: 'stopped',
        desiredRunning: true,
        verifiedConnected: false,
      });
      await expect(connections.assertReady(binding)).rejects.toThrow(
        'WHATSAPP_CONNECTION_NOT_READY',
      );
      await ready();
      const replica = new WhatsAppConnectionRegistry(pool, directory, replicaPool);
      await expect(replica.claim(binding, authorize)).rejects.toThrow(
        'WHATSAPP_CONNECTION_RUNNING',
      );
      await expect(
        replica.claim({ ...binding, storePath: canonicalStore }, authorize),
      ).rejects.toThrow('WHATSAPP_CONNECTION_RUNNING');
    });
    expect(children).toHaveLength(2);
    expect((await registry.get(binding))?.state.verifiedConnected).toBe(false);
    if (!retainedCheck) throw new Error('PAUSED_READINESS_REQUIRED');
    await expect(retainedCheck()).rejects.toThrow('WHATSAPP_CONNECTION_STOPPED');
  });

  test('Stop before gate entry does not pause, dispatch, or resurrect', async () => {
    await connect();
    await connections.disconnect(binding, binding.accountId, authorize);
    const run = jest.fn(async () => undefined);
    await expect(connections.withForward(binding, authorize, run)).rejects.toThrow(
      'WHATSAPP_CONNECTION_NOT_READY',
    );
    expect(run).not.toHaveBeenCalled();
    expect(children).toHaveLength(1);
    await assertLocksReleased();
  });

  test('Stop while the paused authorization is pending prevents run and resume', async () => {
    await connect();
    const entered = barrier();
    const release = barrier();
    requestHook = async (client) => {
      if ((await registry.get(binding, client))?.state.phase === 'stopped') {
        entered.release();
        await release.wait;
      }
    };
    const run = jest.fn(async () => undefined);
    const forward = connections.withForward(binding, authorize, run);
    const outcome = Promise.allSettled([forward]);
    let stopped: ReturnType<WhatsAppConnections['disconnect']> | undefined;
    try {
      await entered.wait;
      stopped = connections.disconnect(binding, binding.accountId, async (client) => {
        await client.query('SELECT 1');
      });
      for (let attempt = 0; attempt < 100; attempt++) {
        if (!(await registry.get(binding))?.state.desiredRunning) break;
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      expect((await registry.get(binding))?.state.desiredRunning).toBe(false);
    } finally {
      release.release();
    }
    expect((await outcome)[0]).toMatchObject({
      status: 'rejected',
      reason: { code: 'WHATSAPP_CONNECTION_NOT_READY' },
    });
    if (!stopped) throw new Error('STOP_REQUEST_REQUIRED');
    await stopped;
    expect(run).not.toHaveBeenCalled();
    expect(children).toHaveLength(1);
    await assertLocksReleased();
  });

  test('durable Stop from another worker fails paused readiness without local cancellation', async () => {
    await connect();
    await expect(
      connections.withForward(binding, authorize, async (ready) => {
        await new WhatsAppConnectionRegistry(pool, directory, replicaPool).disable(
          binding,
          authorize,
        );
        await ready();
      }),
    ).rejects.toThrow('WHATSAPP_CONNECTION_NOT_READY');
    expect(children).toHaveLength(1);
    await assertLocksReleased();
  });

  test('request expiration blocks final readiness but independently consented reception resumes', async () => {
    await connect();
    await expect(
      connections.withForward(binding, authorize, async (ready) => {
        requestValid = false;
        await ready();
      }),
    ).rejects.toThrow('SESSION_INVALID');
    expect(children).toHaveLength(2);
    expect((await registry.get(binding))?.state.desiredRunning).toBe(true);
  });

  test('binding replacement during pause rejects readiness and cannot resume the retired store', async () => {
    await connect();
    await expect(
      connections.withForward(binding, authorize, async (ready) => {
        currentBinding = { ...binding, storePath: join(directory, 'retired-owner-store') };
        await pool.query('UPDATE leaf_whatsapp.connections SET store_path=$2 WHERE tenant_id=$1', [
          binding.tenantId,
          join(directory, 'retired-owner-store'),
        ]);
        await ready();
      }),
    ).rejects.toThrow('WHATSAPP_BINDING_CONFLICT');
    expect(children).toHaveLength(1);
    await assertLocksReleased();
  });

  test('shutdown drains the paused operation, rejects readiness, and cannot resume', async () => {
    await connect();
    const entered = barrier();
    const release = barrier();
    const forward = connections.withForward(binding, authorize, async (ready) => {
      entered.release();
      await release.wait;
      await ready();
    });
    const outcome = Promise.allSettled([forward]);
    await entered.wait;
    let closed = false;
    const shutdown = connections.shutdown().then(() => {
      closed = true;
    });
    expect(closed).toBe(false);
    release.release();
    expect((await outcome)[0]).toMatchObject({
      status: 'rejected',
      reason: { code: 'WHATSAPP_CONNECTION_STOPPED' },
    });
    await shutdown;
    expect(children).toHaveLength(1);
    await assertLocksReleased();
  });

  test('a run failure survives successful receiver resumption', async () => {
    await connect();
    await expect(
      connections.withForward(binding, authorize, async () => {
        throw new FoundationError('WHATSAPP_SEND_UNCERTAIN');
      }),
    ).rejects.toThrow('WHATSAPP_SEND_UNCERTAIN');
    expect(children).toHaveLength(2);
  });

  test('a resume failure must not erase the original uncertain-send classification', async () => {
    await connect();
    const primary = new FoundationError('WHATSAPP_SEND_UNCERTAIN');
    const forward = connections.withForward(binding, authorize, async () => {
      backgroundValid = false;
      throw primary;
    });
    await expect(forward).rejects.toThrow('WHATSAPP_SEND_UNCERTAIN');
    await expect(forward).rejects.toBe(primary);
    expect(failures).toEqual(['WHATSAPP_OWNER_UNAVAILABLE']);
    expect(children).toHaveLength(1);
    await assertLocksReleased();
  });

  test('pre-dispatch error subclass and instance survive a simultaneous resume failure', async () => {
    await connect();
    const primary = new WhatsAppSendNotDispatchedError('WHATSAPP_FORWARD_SOURCE_INVALID');
    const forward = connections.withForward(binding, authorize, async () => {
      backgroundValid = false;
      throw primary;
    });
    await expect(forward).rejects.toBe(primary);
    await expect(forward).rejects.toBeInstanceOf(WhatsAppSendNotDispatchedError);
    expect(failures).toEqual(['WHATSAPP_OWNER_UNAVAILABLE']);
    expect(children).toHaveLength(1);
    await assertLocksReleased();
  });

  test.each<[string, () => FoundationError]>([
    ['uncertain send', () => new FoundationError('WHATSAPP_SEND_UNCERTAIN')],
    [
      'request rejection subclass',
      () => new WhatsAppSendNotDispatchedError('WHATSAPP_FORWARD_SOURCE_INVALID'),
    ],
  ])(
    '%s retains the exact original error across real PG unlock failure',
    async (_label, primaryError) => {
      await connect();
      let gateClient: PoolClient | undefined;
      requestHook = async (client) => {
        if ((await registry.get(binding, client))?.state.phase === 'stopped') gateClient = client;
      };
      const primary = primaryError();
      const errors: Error[] = [];
      let release: jest.SpyInstance<void, [err?: Error | boolean]> | undefined;
      const forward = connections.withForward(binding, authorize, async () => {
        const client = gateClient;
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
        const lost = barrier();
        client.on('error', (error: Error) => {
          errors.push(error);
          lost.release();
        });
        release = jest.spyOn(client, 'release');
        const terminated = await pool.query<{ stopped: boolean }>(
          'SELECT pg_terminate_backend($1) AS stopped',
          [target.pid],
        );
        expect(terminated.rows[0]?.stopped).toBe(true);
        await lost.wait;
        throw primary;
      });
      await expect(forward).rejects.toBe(primary);
      if (primary instanceof WhatsAppSendNotDispatchedError)
        await expect(forward).rejects.toBeInstanceOf(WhatsAppSendNotDispatchedError);
      expect(errors.length).toBeGreaterThanOrEqual(1);
      if (!release) throw new Error('SCOPED_GATE_RELEASE_SPY_REQUIRED');
      expect(release).toHaveBeenCalledTimes(1);
      expect(release).toHaveBeenCalledWith(true);
      expect(failures).toEqual(['WHATSAPP_CONNECTION_UNLOCK_FAILED']);
      expect(children).toHaveLength(2);
      requestHook = undefined;
      await connections.disconnect(binding, binding.accountId, authorize);
      await assertLocksReleased();
    },
  );
});

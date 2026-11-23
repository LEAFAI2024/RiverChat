import { Pool } from 'pg';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import type { WhatsAppMessage } from 'librechat-data-provider';
import type { PoolClient } from 'pg';
import type { WhatsAppBinding } from './types';
import { WhatsAppConnectionRegistry } from './connectionRegistry';
import { WhatsAppStore } from './store';

const integration = process.env.LEAF_WHATSAPP_CAPTURE_PERF_TEST === '1' ? describe : describe.skip;

integration('capture write suppression on disposable PostgreSQL', () => {
  const ownership = randomUUID();
  const container = `leaf-wa-capture-qc-${ownership}`;
  let containerId: string;
  let pool: Pool;
  let store: WhatsAppStore;
  const docker = (...args: string[]): string =>
    execFileSync('docker', args, { encoding: 'utf8', timeout: 30000 }).trim();
  const account = async (tenantId = randomUUID()): Promise<WhatsAppBinding> => {
    const binding: WhatsAppBinding = {
      tenantId,
      riverUserId: 'capture-qc-user',
      accountId: `capture-qc-${randomUUID()}`,
      label: 'Disposable capture QC',
      storePath: `/isolated-capture-qc/${tenantId}`,
      timeZone: 'Asia/Singapore',
    };
    await store.ensureAccount(binding);
    return binding;
  };
  const message: WhatsAppMessage = {
    id: 'message',
    chatId: '60111111111@s.whatsapp.net',
    timestamp: '2026-10-09T01:02:03.123456Z',
    fromMe: false,
    text: 'Explicit isolated test input',
  };
  const snapshot = async (binding: WhatsAppBinding) => {
    const values = [binding.tenantId, binding.riverUserId, binding.accountId];
    const messages = await pool.query<{
      xmin: string;
      payload: WhatsAppMessage | null;
      removed: boolean;
      source_timestamp: string | null;
    }>(
      `SELECT xmin::text,payload,removed,source_timestamp::text
       FROM leaf_whatsapp.messages WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3
       ORDER BY chat_id,message_id`,
      values,
    );
    const accounts = await pool.query<{ xmin: string; source_cursor: string }>(
      `SELECT xmin::text,source_cursor FROM leaf_whatsapp.accounts
       WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3`,
      values,
    );
    expect(accounts.rows).toHaveLength(1);
    return { messages: messages.rows, account: accounts.rows[0] };
  };
  const capture = (binding: WhatsAppBinding, messages: WhatsAppMessage[], sourceCursor: number) =>
    store.capture(binding, binding.accountId, { messages, removals: [], sourceCursor });

  beforeAll(async () => {
    containerId = docker(
      'run',
      '--detach',
      '--name',
      container,
      '--label',
      `leaf.capture-qc=${ownership}`,
      '--publish',
      '127.0.0.1::5432',
      '--tmpfs',
      '/var/lib/postgresql/data',
      '--env',
      'POSTGRES_HOST_AUTH_METHOD=trust',
      '--env',
      'POSTGRES_DB=capture_qc',
      'postgres:17-alpine',
    );
    const portParts = docker('port', containerId, '5432/tcp').split(':');
    const port = Number(portParts[portParts.length - 1]);
    if (!Number.isInteger(port) || port <= 0) throw new Error('INVALID_DISPOSABLE_PORT');
    pool = new Pool({ host: '127.0.0.1', port, database: 'capture_qc', user: 'postgres', max: 4 });
    docker(
      'exec',
      containerId,
      'sh',
      '-c',
      'for attempt in $(seq 1 20); do pg_isready -U postgres -d capture_qc && exit 0; sleep 1; done; exit 1',
    );
    const identity = await pool.query<{ db: string }>('SELECT current_database() AS db');
    if (identity.rows.length !== 1 || identity.rows[0].db !== 'capture_qc') {
      throw new Error('DISPOSABLE_DATABASE_IDENTITY_MISMATCH');
    }
    store = new WhatsAppStore(pool);
    await store.bootstrap();
  }, 60000);

  const removeContainer = () => {
    if (containerId) {
      const owner = docker(
        'inspect',
        '--format',
        '{{index .Config.Labels "leaf.capture-qc"}}',
        containerId,
      );
      if (owner !== ownership) throw new Error('CONTAINER_OWNERSHIP_MISMATCH');
      docker('rm', '--force', '--volumes', containerId);
      if (
        docker('ps', '--all', '--quiet', '--filter', `label=leaf.capture-qc=${ownership}`) !== ''
      ) {
        throw new Error('DISPOSABLE_CONTAINER_CLEANUP_FAILED');
      }
    }
  };
  afterAll(async () => {
    try {
      if (pool) await pool.end();
    } finally {
      removeContainer();
    }
  }, 60000);

  test('identical replay leaves message and account xmin unchanged; edits and timestamps update', async () => {
    const binding = await account();
    await capture(binding, [message], 10);
    const initial = await snapshot(binding);
    expect(initial.messages).toHaveLength(1);
    expect(initial.messages[0].payload).toEqual(message);
    await capture(binding, [message], 10);
    expect(await snapshot(binding)).toEqual(initial);
    const edited = { ...message, text: 'Edited isolated input' };
    await capture(binding, [edited], 10);
    const edit = await snapshot(binding);
    expect(edit.messages[0].xmin).not.toBe(initial.messages[0].xmin);
    expect(edit.messages[0].payload).toEqual(edited);
    expect(edit.account).toEqual(initial.account);
    const later = { ...edited, timestamp: '2026-10-09T01:02:03.123457Z' };
    await capture(binding, [later], 10);
    const changed = await snapshot(binding);
    expect(changed.messages[0].xmin).not.toBe(edit.messages[0].xmin);
    expect(changed.messages[0].source_timestamp).not.toBe(edit.messages[0].source_timestamp);
    expect(changed.messages[0].payload).toEqual(later);
  });

  test('removal is idempotent and existing or removal-first tombstones never resurrect', async () => {
    const binding = await account();
    await capture(binding, [message], 10);
    const live = await snapshot(binding);
    const removals = [
      { chatId: '60111111111@s.whatsapp.net', messageId: 'message' },
      { chatId: '60111111111@s.whatsapp.net', messageId: 'unseen' },
    ];
    const unseen = { ...message, id: 'unseen' };
    await store.capture(binding, binding.accountId, {
      messages: [message, unseen],
      removals,
      sourceCursor: 10,
    });
    const removed = await snapshot(binding);
    expect(removed.messages).toHaveLength(2);
    expect(removed.messages[0].xmin).not.toBe(live.messages[0].xmin);
    for (const row of removed.messages)
      expect(row).toMatchObject({ payload: null, source_timestamp: null, removed: true });
    await store.capture(binding, binding.accountId, {
      messages: [message, unseen],
      removals,
      sourceCursor: 10,
    });
    expect(await snapshot(binding)).toEqual(removed);
    await capture(binding, [{ ...message, text: 'Attempted resurrection' }, unseen], 0);
    expect(await snapshot(binding)).toEqual(removed);
    expect(
      (await store.messages(binding, binding.accountId, '60111111111@s.whatsapp.net')).items,
    ).toEqual([]);
    expect((await store.chats(binding, binding.accountId)).items).toEqual([]);
  });

  test('claimSource suppresses repeated writes while preserving conflicts, authorization and tenant isolation', async () => {
    const binding = await account();
    const other = await account();
    const directory = mkdtempSync(join(tmpdir(), 'leaf-whatsapp-capture-claim-'));
    const source = (name: string) => {
      const path = join(directory, name);
      writeFileSync(path, name);
      const resolved = realpathSync(path);
      return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    };
    const canonical = source('wacli.db');
    const conflicting = source('conflict.db');
    const beforeDenied = source('before-denied.db');
    const deniedCanonical = source('after-denied.db');
    const readClaim = async (client: Pool | PoolClient, target: WhatsAppBinding) => {
      const result = await client.query<{ xmin: string; canonical_source_ref: string | null }>(
        `SELECT xmin::text,canonical_source_ref FROM leaf_whatsapp.accounts
         WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3`,
        [target.tenantId, target.riverUserId, target.accountId],
      );
      expect(result.rows).toHaveLength(1);
      return result.rows[0];
    };
    try {
      const initial = await readClaim(pool, binding);
      const otherInitial = await readClaim(pool, other);
      expect(initial.canonical_source_ref).toBeNull();
      const observed: Array<string | null> = [];
      const authorize = async (client: PoolClient) => {
        observed.push((await readClaim(client, binding)).canonical_source_ref);
      };
      await store.claimSource(binding, binding.accountId, canonical, authorize);
      expect(observed).toEqual([null, canonical]);
      const claimed = await readClaim(pool, binding);
      expect(claimed.canonical_source_ref).toBe(canonical);
      expect(claimed.xmin).not.toBe(initial.xmin);
      observed.length = 0;
      await store.claimSource(binding, binding.accountId, canonical, authorize);
      expect(observed).toEqual([canonical, canonical]);
      expect(await readClaim(pool, binding)).toEqual(claimed);
      await expect(store.claimSource(binding, binding.accountId, conflicting)).rejects.toThrow(
        'WHATSAPP_BINDING_CONFLICT',
      );
      await expect(store.claimSource(other, other.accountId, canonical)).rejects.toThrow(
        'WHATSAPP_BINDING_CONFLICT',
      );
      await expect(
        store.claimSource({ ...binding, tenantId: other.tenantId }, binding.accountId, canonical),
      ).rejects.toThrow('WHATSAPP_ACCOUNT_NOT_FOUND');
      await expect(
        store.claimSource(other, other.accountId, beforeDenied, async () => {
          throw new Error('QC_AUTHORIZATION_DENIED');
        }),
      ).rejects.toThrow('QC_AUTHORIZATION_DENIED');
      let calls = 0;
      await expect(
        store.claimSource(other, other.accountId, deniedCanonical, async (client) => {
          calls += 1;
          if (calls === 2) {
            expect((await readClaim(client, other)).canonical_source_ref).toBe(deniedCanonical);
            throw new Error('QC_AUTHORIZATION_REVOKED');
          }
        }),
      ).rejects.toThrow('QC_AUTHORIZATION_REVOKED');
      expect(calls).toBe(2);
      expect(await readClaim(pool, binding)).toEqual(claimed);
      expect(await readClaim(pool, other)).toEqual(otherInitial);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test('cursor updates only on advancement and identical IDs remain tenant isolated', async () => {
    const first = await account();
    const second = await account();
    await capture(first, [message], 10);
    await capture(second, [{ ...message, text: 'Other tenant input' }], 3);
    const original = await snapshot(first);
    const other = await snapshot(second);
    for (const cursor of [10, 2, 0]) {
      await capture(first, [message], cursor);
      expect(await snapshot(first)).toEqual(original);
    }
    await capture(first, [message], 11);
    const advanced = await snapshot(first);
    expect(advanced.account.source_cursor).toBe('11');
    expect(advanced.account.xmin).not.toBe(original.account.xmin);
    expect(advanced.messages).toEqual(original.messages);
    await store.capture(first, first.accountId, {
      messages: [],
      removals: [{ chatId: '60111111111@s.whatsapp.net', messageId: 'message' }],
      sourceCursor: 0,
    });
    expect((await snapshot(first)).account).toEqual(advanced.account);
    expect(await snapshot(second)).toEqual(other);
    await expect(capture({ ...first, tenantId: randomUUID() }, [message], 99)).rejects.toThrow(
      'WHATSAPP_ACCOUNT_NOT_FOUND',
    );
    expect(await snapshot(second)).toEqual(other);
  });

  test('capture drain status and cursor survive registry restart in isolated PostgreSQL', async () => {
    const registry = new WhatsAppConnectionRegistry(pool, tmpdir(), pool);
    await registry.bootstrap();
    const created = await registry.create(
      { tenantId: randomUUID(), riverUserId: 'capture-drain-qc-user' },
      { label: 'Capture drain QC', timeZone: 'Asia/Singapore' },
      async (client: PoolClient) => {
        const result = await client.query<{ authorized: boolean }>(
          'SELECT current_database()=$1 AS authorized',
          ['capture_qc'],
        );
        if (result.rows[0]?.authorized !== true) throw new Error('WRONG_CAPTURE_QC_DATABASE');
      },
    );
    const { binding } = await registry.enable(created.binding, async (client: PoolClient) => {
      const result = await client.query<{ authorized: boolean }>(
        'SELECT current_database()=$1 AS authorized',
        ['capture_qc'],
      );
      if (result.rows[0]?.authorized !== true) throw new Error('WRONG_CAPTURE_QC_DATABASE');
    });
    const lease = await registry.claim(binding, async () => {});
    await registry.captureState(binding, lease.token, lease.client, 'capturing');
    await registry.captureState(binding, lease.token, lease.client, 'draining');
    await registry.captureState(binding, lease.token, lease.client, 'drained', 42);

    const restarted = new WhatsAppConnectionRegistry(pool, tmpdir(), pool);
    await restarted.bootstrap();
    await expect(restarted.get(binding)).resolves.toMatchObject({
      state: {
        capture: {
          phase: 'drained',
          sourceCursor: 42,
          completedAt: expect.any(String),
        },
      },
    });
    await registry.finish(binding, lease.token, lease.client, 'stopped');
  });
});

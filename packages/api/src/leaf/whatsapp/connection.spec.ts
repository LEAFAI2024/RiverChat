import express from 'express';
import request from 'supertest';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Pool, Client } from 'pg';
import { PassThrough } from 'node:stream';
import { createHash, randomUUID } from 'node:crypto';
import childProcess, { ChildProcess } from 'node:child_process';
import { mkdtemp, writeFile, readFile, realpath, rm, mkdir, symlink } from 'node:fs/promises';
import type { WhatsAppConnectionState, WhatsAppSyncResponse } from 'librechat-data-provider';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type { PoolClient } from 'pg';
import type {
  ConnectionAuthorize,
  ConnectionRecord,
  ConnectionRecoveryUpdate,
  WhatsAppCapturePhase,
} from './connectionRegistry';
import type { WhatsAppBinding, WhatsAppOwner } from './types';
import type { ConnectionRegistry } from './connection';
import { connectionCreateSchema, WhatsAppConnectionRegistry } from './connectionRegistry';
import { createWhatsAppConnectionRouter } from './connectionHttp';
import { FoundationError } from '../foundation/types';
import { WhatsAppConnections } from './connection';
import * as receiver from './connectionProcess';

const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;
beforeEach(() => {
  Object.defineProperty(process, 'platform', { ...platformDescriptor, writable: true });
});
afterEach(() => {
  jest.restoreAllMocks();
  Object.defineProperty(process, 'platform', platformDescriptor);
});

/** In-memory registry boundary is synthetic, not PostgreSQL acceptance evidence. */
class RegistryFixture implements ConnectionRegistry {
  rows = new Map<string, ConnectionRecord>();
  client = Object.assign(new Client(), { release: jest.fn() });
  finishCount = 0;
  heartbeatCount = 0;
  lock = false;
  companyLineHandoverEnables: boolean[] = [];
  async bootstrap() {}
  async create(
    owner: WhatsAppOwner,
    input: { label: string; timeZone: string },
    authorize: ConnectionAuthorize,
  ) {
    await authorize(this.client);
    const id = randomUUID();
    const binding = { ...owner, ...input, accountId: id, storePath: join(tmpdir(), id) };
    const row = {
      binding,
      registered: true,
      authenticated: false,
      state: {
        accountId: id,
        desiredRunning: false,
        verifiedConnected: false,
        phase: 'idle' as const,
      },
    };
    await authorize(this.client);
    this.rows.set(id, row);
    return row;
  }

  async bindings() {
    return [...this.rows.values()].filter((row) => row.registered).map((row) => row.binding);
  }

  async preferredAccount(): Promise<string | undefined> {
    throw new Error('UNEXPECTED_FIXTURE_PREFERRED_ACCOUNT_READ');
  }

  async get(binding: WhatsAppBinding) {
    return this.rows.get(binding.accountId);
  }

  async enable(
    binding: WhatsAppBinding,
    authorize: ConnectionAuthorize,
    allowCompanyLineHandover = false,
  ) {
    this.companyLineHandoverEnables.push(allowCompanyLineHandover);
    await authorize(this.client);
    const row = this.rows.get(binding.accountId);
    if (!row) throw new Error('fixture account required');
    await authorize(this.client);
    row.state.desiredRunning = true;
    return row;
  }

  async enableAuthenticated(binding: WhatsAppBinding, authorize: ConnectionAuthorize) {
    await authorize(this.client);
    const row = this.rows.get(binding.accountId);
    if (!row?.registered || !row.authenticated)
      throw new FoundationError('WHATSAPP_CONNECTION_AUTH_REQUIRED');
    row.state.desiredRunning = true;
    return row;
  }

  async disable(binding: WhatsAppBinding, authorize: ConnectionAuthorize) {
    await authorize(this.client);
    const row = this.rows.get(binding.accountId)!;
    await authorize(this.client);
    row.state.desiredRunning = false;
  }

  async cancelPairing(binding: WhatsAppBinding, authorize: ConnectionAuthorize) {
    await authorize(this.client);
    const row = this.rows.get(binding.accountId);
    if (!row || row.authenticated || row.state.phase !== 'pairing') {
      throw new FoundationError('WHATSAPP_CONNECTION_PAIRING_NOT_CANCELLABLE');
    }
    row.state = {
      accountId: binding.accountId,
      phase: 'stopped',
      desiredRunning: false,
      verifiedConnected: false,
    };
  }

  async claim(binding: WhatsAppBinding, authorize: ConnectionAuthorize) {
    if (this.lock) throw new FoundationError('WHATSAPP_CONNECTION_RUNNING');
    await authorize(this.client);
    this.lock = true;
    const row = this.rows.get(binding.accountId)!;
    row.state.phase = row.authenticated ? 'reconnecting' : 'pairing';
    return { client: this.client, token: randomUUID() };
  }

  async heartbeat(binding: WhatsAppBinding) {
    this.heartbeatCount++;
    return this.rows.get(binding.accountId)!.state.desiredRunning;
  }

  async observe(
    binding: WhatsAppBinding,
    _token: string,
    _client: PoolClient,
    phase: WhatsAppConnectionState['phase'],
    qr?: { code: string; expiresAt: Date },
  ) {
    const row = this.rows.get(binding.accountId)!;
    if (!row.state.desiredRunning) throw new FoundationError('WHATSAPP_CONNECTION_STOPPED');
    row.state = {
      accountId: binding.accountId,
      phase,
      desiredRunning: true,
      verifiedConnected: phase === 'connected',
      ...(row.state.recovery ? { recovery: row.state.recovery } : {}),
      ...(row.state.capture ? { capture: row.state.capture } : {}),
    };
    if (qr) {
      row.state.qrCode = qr.code;
      row.state.qrExpiresAt = qr.expiresAt.toISOString();
    }
    if (phase === 'connected') row.authenticated = true;
  }

  async updateRecovery(
    binding: WhatsAppBinding,
    _token: string,
    _client: PoolClient,
    update: ConnectionRecoveryUpdate,
  ) {
    const state = this.rows.get(binding.accountId)!.state;
    const at = 'at' in update ? update.at : new Date().toISOString();
    const current = state.recovery;
    if (update.type === 'gap_detected') {
      state.recovery = {
        status: 'gap_detected',
        coverage: 'unverified',
        disconnectedAt: update.at,
      };
    } else if (update.type === 'reconnected') {
      state.recovery = {
        ...(current ?? {
          status: 'gap_detected' as const,
          coverage: 'unverified' as const,
          disconnectedAt: at,
        }),
        status: update.replayCompleted ? 'replay_received' : 'replay_pending',
        reconnectedAt: update.at,
      };
    } else if (update.type === 'replay_announced') {
      if (current)
        state.recovery = {
          ...current,
          status: 'replay_announced',
          offlineSyncPreview: update.preview,
        };
    } else if (update.type === 'replay_received') {
      if (current)
        state.recovery = {
          ...current,
          status: 'replay_received',
          offlineSyncCount: update.count,
          offlineSyncCompletedAt: update.at,
        };
    } else if (update.type === 'archive_captured') {
      if (current)
        state.recovery = {
          ...current,
          status: 'archive_captured',
          archiveCapture: {
            captured: update.captured,
            reconciled: update.reconciled,
            sourceCursor: update.sourceCursor,
            capturedAt: update.at,
          },
          errorCode: undefined,
        };
    } else if (current) {
      state.recovery = { ...current, status: 'capture_failed', errorCode: update.errorCode };
    }
  }

  async finish(
    binding: WhatsAppBinding,
    _token: string,
    _client: PoolClient,
    phase: 'stopped' | 'expired' | 'failed',
    errorCode?: string,
  ) {
    const row = this.rows.get(binding.accountId)!;
    row.state = {
      accountId: binding.accountId,
      phase,
      desiredRunning: phase === 'stopped' && row.state.desiredRunning,
      verifiedConnected: false,
      ...(row.state.capture ? { capture: row.state.capture } : {}),
      ...(errorCode ? { errorCode } : {}),
    };
    this.finishCount++;
    this.lock = false;
  }

  async authenticated(binding: WhatsAppBinding) {
    const row = this.rows.get(binding.accountId)!;
    row.authenticated = true;
    row.state = {
      accountId: binding.accountId,
      phase: 'reconnecting',
      desiredRunning: true,
      verifiedConnected: false,
      ...(row.state.capture ? { capture: row.state.capture } : {}),
    };
  }

  async captureState(
    binding: WhatsAppBinding,
    _token: string,
    _client: PoolClient,
    phase: WhatsAppCapturePhase,
    sourceCursor?: number,
    errorCode?: string,
  ) {
    const row = this.rows.get(binding.accountId);
    if (!row) throw new FoundationError('WHATSAPP_CONNECTION_STOPPED');
    let cursor = row.state.capture?.sourceCursor;
    if (sourceCursor !== undefined) cursor = Math.max(sourceCursor, cursor ?? 0);
    let completedAt = row.state.capture?.completedAt;
    if (phase === 'idle' || phase === 'drained' || phase === 'failed')
      completedAt = new Date().toISOString();
    row.state.capture = {
      phase,
      ...(cursor !== undefined ? { sourceCursor: cursor } : {}),
      ...(completedAt ? { completedAt } : {}),
      ...(errorCode ? { errorCode } : {}),
    };
  }

  async recoverable() {
    return [...this.rows.values()].filter((row) => row.authenticated && row.state.desiredRunning);
  }
}

function syntheticChild(): ChildProcessWithoutNullStreams {
  const child = new ChildProcess();
  Object.assign(child, {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    stdin: new PassThrough(),
  });
  return child as ChildProcessWithoutNullStreams;
}

function closeSyntheticChild(child: ChildProcessWithoutNullStreams): void {
  Object.assign(child, { exitCode: 0, signalCode: null });
  child.emit('close', 0, null);
}

function spawnSyntheticOwnedReceiver(child: ChildProcessWithoutNullStreams) {
  jest.spyOn(childProcess, 'spawn').mockReturnValue(child);
  return receiver.spawnWhatsAppReceiver(
    {
      executablePath: join(tmpdir(), 'wacli'),
      executableSha256: 'a'.repeat(64),
      storeRoot: tmpdir(),
      maxReceivers: 1,
    },
    join(tmpdir(), 'whatsapp-receiver-store'),
    false,
  );
}

function mockWindowsTreeTermination(
  child: ChildProcessWithoutNullStreams,
  failure: Error | null = null,
) {
  return jest.spyOn(childProcess, 'execFile').mockImplementation(((
    _file: string,
    _args: readonly string[],
    _options: object,
    callback: (error: Error | null, stdout: string, stderr: string) => void,
  ) => {
    if (!failure) closeSyntheticChild(child);
    callback(failure, '', '');
    return syntheticChild();
  }) as typeof childProcess.execFile);
}

describe('Windows WhatsApp receiver stop', () => {
  let previousSystemRoot: string | undefined;

  beforeEach(() => {
    previousSystemRoot = process.env.SystemRoot;
    process.env.SystemRoot = 'C:\\Windows';
    Object.defineProperty(process, 'platform', { ...platformDescriptor, value: 'win32' });
  });

  afterEach(() => {
    jest.useRealTimers();
    if (previousSystemRoot === undefined) delete process.env.SystemRoot;
    else process.env.SystemRoot = previousSystemRoot;
  });

  test('terminates only the spawned receiver tree and waits for its root to close', async () => {
    const child = syntheticChild();
    Object.assign(child, { pid: 1234, exitCode: null, signalCode: null });
    const ownedChild = spawnSyntheticOwnedReceiver(child);
    const directKill = jest.spyOn(child, 'kill');
    const execFile = mockWindowsTreeTermination(child);

    await receiver.stopWhatsAppReceiver(ownedChild);

    expect(execFile).toHaveBeenCalledWith(
      'C:\\Windows\\System32\\taskkill.exe',
      ['/PID', '1234', '/T', '/F'],
      expect.objectContaining({ shell: false, windowsHide: true, timeout: 5000 }),
      expect.any(Function),
    );
    expect(directKill).not.toHaveBeenCalled();
  });

  test('rejects an unowned child without invoking a process terminator', async () => {
    const child = syntheticChild();
    Object.assign(child, { pid: 2345, exitCode: null, signalCode: null });
    const directKill = jest.spyOn(child, 'kill');
    const execFile = jest.spyOn(childProcess, 'execFile');

    await expect(receiver.stopWhatsAppReceiver(child)).rejects.toMatchObject({
      code: 'WHATSAPP_CONNECTION_STOP_FAILED',
    });

    expect(directKill).not.toHaveBeenCalled();
    expect(execFile).not.toHaveBeenCalled();
  });

  test('fails closed when Windows cannot terminate the owned process tree', async () => {
    const child = syntheticChild();
    Object.assign(child, { pid: 3456, exitCode: null, signalCode: null });
    const ownedChild = spawnSyntheticOwnedReceiver(child);
    const directKill = jest.spyOn(child, 'kill');
    const execFile = mockWindowsTreeTermination(child, new Error('synthetic taskkill failure'));

    await expect(receiver.stopWhatsAppReceiver(ownedChild)).rejects.toMatchObject({
      code: 'WHATSAPP_CONNECTION_STOP_FAILED',
    });
    expect(execFile).toHaveBeenCalledTimes(1);
    expect(directKill).not.toHaveBeenCalled();
  });

  test('accepts an owned receiver that closes naturally while taskkill reports it gone', async () => {
    const child = syntheticChild();
    Object.assign(child, { pid: 3678, exitCode: null, signalCode: null });
    const ownedChild = spawnSyntheticOwnedReceiver(child);
    const execFile = jest.spyOn(childProcess, 'execFile').mockImplementation(((
      _file: string,
      _args: readonly string[],
      _options: object,
      callback: (error: Error | null, stdout: string, stderr: string) => void,
    ) => {
      closeSyntheticChild(child);
      callback(new Error('synthetic process already exited'), '', '');
      return syntheticChild();
    }) as typeof childProcess.execFile);

    await expect(receiver.stopWhatsAppReceiver(ownedChild)).resolves.toBeUndefined();
    expect(execFile).toHaveBeenCalledTimes(1);
  });

  test('fails closed when the Windows system directory is unavailable', async () => {
    const child = syntheticChild();
    Object.assign(child, { pid: 4567, exitCode: null, signalCode: null });
    const ownedChild = spawnSyntheticOwnedReceiver(child);
    const execFile = jest.spyOn(childProcess, 'execFile');
    delete process.env.SystemRoot;

    await expect(receiver.stopWhatsAppReceiver(ownedChild)).rejects.toMatchObject({
      code: 'WHATSAPP_CONNECTION_STOP_FAILED',
    });
    expect(execFile).not.toHaveBeenCalled();
  });
});

describe('Unix WhatsApp receiver stop', () => {
  test('escalates from TERM to KILL before releasing receiver ownership', async () => {
    Object.defineProperty(process, 'platform', { ...platformDescriptor, value: 'linux' });
    jest.useFakeTimers();
    const child = syntheticChild();
    Object.assign(child, { pid: 5678, exitCode: null, signalCode: null });
    const ownedChild = spawnSyntheticOwnedReceiver(child);
    const kill = jest.spyOn(child, 'kill').mockImplementation((signal) => {
      if (signal === 'SIGKILL') closeSyntheticChild(child);
      return true;
    });

    const stopping = receiver.stopWhatsAppReceiver(ownedChild);
    await jest.advanceTimersByTimeAsync(5000);
    await expect(stopping).resolves.toBeUndefined();
    expect(kill.mock.calls.map(([signal]) => signal)).toEqual(['SIGTERM', 'SIGKILL']);
  });
});

async function settle() {
  for (let i = 0; i < 1000; i++) await new Promise<void>((resolve) => setImmediate(resolve));
}

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let i = 0; i < 10000; i++) {
    if (predicate()) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  throw new Error('Synthetic lifecycle did not reach expected state');
}

function barrier() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
}

function socketStore(bytes: number, extra = ''): string {
  const prefix = join(tmpdir(), 'socket-test-') + extra;
  return prefix + 'a'.repeat(bytes - Buffer.byteLength(join(prefix, '.send.sock'), 'utf8'));
}

describe('official event and process boundary', () => {
  test('parses genuine envelope shape across chunks; plain terminal output never connects', () => {
    const decoder = new receiver.WhatsAppEventDecoder();
    expect(decoder.push(Buffer.from('Connected.\n{"event":"qr_'))).toEqual([]);
    expect(decoder.push(Buffer.from('code","ts":10,"data":{"code":"synthetic-QR"}}\n'))).toEqual([
      { event: 'qr_code', ts: 10, code: 'synthetic-QR' },
    ]);
    expect(decoder.push(Buffer.from('{"event":"connected","ts":11}\n'))).toEqual([
      { event: 'connected', ts: 11 },
    ]);
  });
  test('keeps only bounded server offline-sync counts and rejects malformed counts', () => {
    const decoder = new receiver.WhatsAppEventDecoder();
    expect(
      decoder.push(
        Buffer.from(
          JSON.stringify({
            event: 'offline_sync_preview',
            ts: 12,
            data: {
              total: 7,
              messages: 5,
              receipts: 1,
              notifications: 0,
              app_data_changes: 1,
              private_payload: 'must not leave the decoder',
            },
          }) + '\n',
        ),
      ),
    ).toEqual([
      {
        event: 'offline_sync_preview',
        ts: 12,
        offlineSyncPreview: {
          total: 7,
          messages: 5,
          receipts: 1,
          notifications: 0,
          appDataChanges: 1,
        },
      },
    ]);
    expect(
      decoder.push(
        Buffer.from(
          JSON.stringify({ event: 'offline_sync_completed', ts: 13, data: { count: 6 } }) + '\n',
        ),
      ),
    ).toEqual([{ event: 'offline_sync_completed', ts: 13, offlineSyncCount: 6 }]);
    expect(() =>
      new receiver.WhatsAppEventDecoder().push(
        Buffer.from('{"event":"offline_sync_completed","ts":13,"data":{"count":-1}}\n'),
      ),
    ).toThrow('WHATSAPP_CONNECTION_EVENT_INVALID');
  });
  test.each(['{"event":"qr_code","ts":1}\n', '{"event":"connected"}\n', '{broken}\n'])(
    'rejects malformed events %s',
    (line) => {
      expect(() => new receiver.WhatsAppEventDecoder().push(Buffer.from(line))).toThrow(
        'WHATSAPP_CONNECTION_EVENT_INVALID',
      );
    },
  );
  test('bounds event lines instead of retaining unlimited stderr', () => {
    expect(() => new receiver.WhatsAppEventDecoder().push(Buffer.alloc(65537, 65))).toThrow(
      'WHATSAPP_CONNECTION_EVENT_INVALID',
    );
  });
  test('retains the unsupported-payload warning identifier without private message data', () => {
    const line = JSON.stringify({
      event: 'warning',
      ts: 10,
      data: {
        code: 'unhandled_message_payload',
        message: 'synthetic private provider diagnostic',
        chat_jid: 'synthetic-private-chat',
        msg_id: 'synthetic-private-message',
        payload: 'syntheticUnsupportedMessage',
      },
    });
    expect(new receiver.WhatsAppEventDecoder().push(Buffer.from(line + '\n'))).toEqual([
      { event: 'warning', ts: 10, code: 'unhandled_message_payload' },
    ]);
  });
  test('uses explicit store and receive-only commands, never logout/send or shell arguments', () => {
    expect(receiver.connectionArguments(join(tmpdir(), 'synthetic-store'), true)).toEqual([
      '--store',
      join(tmpdir(), 'synthetic-store'),
      '--events',
      'auth',
      '--follow',
    ]);
    expect(receiver.connectionArguments(join(tmpdir(), 'synthetic-store'), false)).toEqual([
      '--store',
      join(tmpdir(), 'synthetic-store'),
      '--events',
      'sync',
      '--follow',
      '--stale-threshold',
      '90000ms',
      '--presence-mode',
      'quiet',
      '--max-messages',
      '0',
      '--max-db-size',
      '0',
    ]);
    expect(() => receiver.connectionArguments(join(tmpdir(), 'store'), false, 140_000)).toThrow(
      'WHATSAPP_CONNECTION_CONFIG_INVALID',
    );
    expect(() => receiver.connectionArguments('relative', false)).toThrow('CONFIG_INVALID');
    expect(receiver.providerStatusArguments(join(tmpdir(), 'synthetic-store'))).toEqual([
      '--store',
      join(tmpdir(), 'synthetic-store'),
      '--read-only',
      '--json',
      'auth',
      'status',
    ]);
    expect(() => receiver.providerStatusArguments('relative')).toThrow('CONFIG_INVALID');
  });
  test('reads identity with a pinned executable, bounded output, and a read-only command', async () => {
    const executablePath = process.execPath;
    const executableBytes = await readFile(executablePath);
    const config = {
      executablePath,
      executableSha256: createHash('sha256').update(executableBytes).digest('hex'),
      storeRoot: tmpdir(),
      maxReceivers: 1,
    };
    const storePath = join(tmpdir(), 'synthetic-provider-store');
    const implementation = (
      file: string,
      args: readonly string[],
      options: childProcess.ExecFileOptions,
      callback: (error: Error | null, stdout: string, stderr: string) => void,
    ) => {
      expect(file).toBe(executablePath);
      expect(args).toEqual(receiver.providerStatusArguments(storePath));
      expect(options.shell).toBe(false);
      expect(options.timeout).toBe(10000);
      expect(options.maxBuffer).toBe(65536);
      callback(null, '{"authenticated":true,"linked_jid":"60164154938@s.whatsapp.net"}', '');
      return new childProcess.ChildProcess();
    };
    const execFile = jest
      .spyOn(childProcess, 'execFile')
      .mockImplementation(implementation as typeof childProcess.execFile);

    await expect(receiver.readWhatsAppProviderAuthStatus(config, storePath)).resolves.toContain(
      '60164154938@s.whatsapp.net',
    );
    expect(execFile).toHaveBeenCalledTimes(1);
  });
  test.each([true, false])('Windows %s command accepts 107-byte socket paths exactly', (pair) => {
    jest.replaceProperty(process, 'platform', 'win32');
    try {
      const store = socketStore(107);
      expect(Buffer.byteLength(join(store, '.send.sock'), 'utf8')).toBe(107);
      expect(receiver.connectionArguments(store, pair).slice(0, 2)).toEqual(['--store', store]);
    } finally {
      jest.restoreAllMocks();
    }
  });
  test.each([
    [108, true],
    [108, false],
    [109, true],
    [109, false],
  ] as const)('Windows %i-byte socket path rejects before spawn (pair=%s)', (bytes, pair) => {
    jest.replaceProperty(process, 'platform', 'win32');
    const spawn = jest.spyOn(childProcess, 'spawn').mockReturnValue(syntheticChild());
    try {
      const store = socketStore(bytes);
      const config = {
        executablePath: join(tmpdir(), 'not-executed'),
        executableSha256: '0'.repeat(64),
        storeRoot: tmpdir(),
        maxReceivers: 1,
      };
      expect(() => receiver.spawnWhatsAppReceiver(config, store, pair)).toThrow(
        new FoundationError('WHATSAPP_CONNECTION_SOCKET_PATH_TOO_LONG'),
      );
      expect(spawn).not.toHaveBeenCalled();
    } finally {
      jest.restoreAllMocks();
    }
  });
  test('Windows socket limit counts UTF-8 bytes including suffix, not characters', () => {
    jest.replaceProperty(process, 'platform', 'win32');
    try {
      const valid = socketStore(107, '界');
      const invalid = socketStore(108, '界');
      expect(join(invalid, '.send.sock').length).toBeLessThan(108);
      expect(receiver.connectionArguments(valid, false)[1]).toBe(valid);
      expect(() => receiver.connectionArguments(invalid, false)).toThrow(
        new FoundationError('WHATSAPP_CONNECTION_SOCKET_PATH_TOO_LONG'),
      );
      expect(() => receiver.connectionArguments(valid + '\0', false)).toThrow('CONFIG_INVALID');
    } finally {
      jest.restoreAllMocks();
    }
  });
  test('Windows socket limit does not change non-Windows CLI arguments', () => {
    jest.replaceProperty(process, 'platform', 'linux');
    try {
      const store = socketStore(199);
      expect(receiver.connectionArguments(store, false)[1]).toBe(store);
    } finally {
      jest.restoreAllMocks();
    }
  });
  test('spawn receives only OS environment keys and exact store without server secrets', () => {
    const original = process.env;
    const child = syntheticChild();
    const spawn = jest.spyOn(childProcess, 'spawn').mockReturnValue(child);
    try {
      process.env = {
        ...original,
        LEAF_CONNECTION_TEST_SECRET: 'synthetic-secret-not-real-credential',
        WACLI_DEVICE_LABEL: 'a different environment override',
        WACLI_STORE: 'forbidden-inherited-store',
      };
      const store = join(tmpdir(), 'isolated-env-test');
      receiver.spawnWhatsAppReceiver(
        {
          executablePath: join(tmpdir(), 'not-executed'),
          executableSha256: '0'.repeat(64),
          storeRoot: tmpdir(),
          maxReceivers: 1,
        },
        store,
        false,
      );
      expect(spawn).toHaveBeenCalledTimes(1);
      const options = spawn.mock.calls[0][2];
      expect(options?.shell).toBe(false);
      expect(
        Object.keys(options?.env ?? {}).every((key) =>
          ['SystemRoot', 'WINDIR', 'PATH', 'TEMP', 'TMP'].includes(key),
        ),
      ).toBe(true);
      expect(options?.env).not.toHaveProperty('LEAF_CONNECTION_TEST_SECRET');
      expect(options?.env).not.toHaveProperty('WACLI_STORE');
      expect(spawn.mock.calls[0][1]).toEqual(receiver.connectionArguments(store, false));
    } finally {
      process.env = original;
      spawn.mockRestore();
    }
  });
  test('uses the fixed AI server device label for pairing only, without widening the child environment', () => {
    const original = process.env;
    const spawn = jest.spyOn(childProcess, 'spawn').mockReturnValue(syntheticChild());
    try {
      process.env = {
        ...original,
        LEAF_CONNECTION_TEST_SECRET: 'synthetic-secret-not-real-credential',
        WACLI_DEVICE_LABEL: 'a different environment override',
      };
      const store = join(tmpdir(), 'pairing-device-label-test');
      receiver.spawnWhatsAppReceiver(
        {
          executablePath: join(tmpdir(), 'not-executed'),
          executableSha256: '0'.repeat(64),
          storeRoot: tmpdir(),
          maxReceivers: 1,
        },
        store,
        true,
      );

      const options = spawn.mock.calls[0][2];
      expect(options?.env?.WACLI_DEVICE_LABEL).toBe('AI server');
      expect(
        Object.keys(options?.env ?? {}).every((key) =>
          ['SystemRoot', 'WINDIR', 'PATH', 'TEMP', 'TMP', 'WACLI_DEVICE_LABEL'].includes(key),
        ),
      ).toBe(true);
      expect(options?.env).not.toHaveProperty('LEAF_CONNECTION_TEST_SECRET');

      receiver.spawnWhatsAppReceiver(
        {
          executablePath: join(tmpdir(), 'not-executed'),
          executableSha256: '0'.repeat(64),
          storeRoot: tmpdir(),
          maxReceivers: 1,
        },
        store,
        false,
      );
      expect(spawn.mock.calls[1][2]?.env).not.toHaveProperty('WACLI_DEVICE_LABEL');
    } finally {
      process.env = original;
      spawn.mockRestore();
    }
  });
  test.each(['', '  ', null, undefined])('required create fields reject %s', (value) => {
    expect(
      connectionCreateSchema.safeParse({ label: value, timeZone: 'Asia/Singapore' }).success,
    ).toBe(false);
  });
  test('rejects guessed zones, paths and forged owners', () => {
    expect(connectionCreateSchema.safeParse({ label: 'Work', timeZone: 'invalid' }).success).toBe(
      false,
    );
    expect(
      connectionCreateSchema.safeParse({
        label: 'Work',
        timeZone: 'Asia/Singapore',
        storePath: '/private',
      }).success,
    ).toBe(false);
    expect(
      connectionCreateSchema.safeParse({
        label: 'Work',
        timeZone: 'Asia/Singapore',
        tenantId: 'forged',
      }).success,
    ).toBe(false);
  });
});

describe('connection lifecycle with synthetic external registry/process', () => {
  const pool = new Pool({ port: 1, connectionTimeoutMillis: 20 });
  const receiverPool = new Pool({ port: 1, max: 4, connectionTimeoutMillis: 20 });
  const owner = { tenantId: 'synthetic-tenant', riverUserId: 'synthetic-user' };
  const origin = 'http://localhost:33090';
  let directory: string;
  let binding: WhatsAppBinding;
  let registry: RegistryFixture;
  let connections: WhatsAppConnections;
  let child: ChildProcessWithoutNullStreams;
  let revoked: boolean;
  let backgroundRevoked: boolean;
  let expectShutdownFailure: boolean;
  let capture: jest.Mock<
    Promise<WhatsAppSyncResponse | void>,
    [WhatsAppBinding, ConnectionAuthorize]
  >;
  let authorizeBackground: jest.Mock<Promise<void>, [WhatsAppBinding, PoolClient]>;
  let report: jest.Mock<void, [string]>;
  let app: express.Express;
  let config: receiver.WhatsAppConnectionConfig;
  let allowPersonalAccountCreation: boolean;
  let companyAccount: boolean;
  let companyPairingAllowed: boolean;
  let verifyConnectedIdentity: jest.Mock<Promise<void>, [WhatsAppBinding, PoolClient]>;
  const check: ConnectionAuthorize = async () => {
    if (revoked) throw new FoundationError('SESSION_INVALID');
  };
  const captureResponse = (sourceCursor = 0): WhatsAppSyncResponse => ({
    captured: 0,
    reconciled: 0,
    sourceCursor,
    source: 'local_wacli_store',
  });
  const event = (
    name: string,
    data?: Record<string, unknown>,
    target: ChildProcessWithoutNullStreams = child,
  ) =>
    target.stderr.emit(
      'data',
      Buffer.from(
        JSON.stringify({ event: name, ts: Date.now(), ...(data ? { data } : {}) }) + '\n',
      ),
    );
  const receiveConnected = async (receiverChild: ChildProcessWithoutNullStreams = child) => {
    event('connected');
    await waitFor(() =>
      jest.mocked(receiver.spawnWhatsAppReceiver).mock.calls.some((args) => args[2] === false),
    );
    event('connected', undefined, receiverChild);
    await waitFor(() =>
      ['connected', 'failed'].includes(registry.rows.get(binding.accountId)!.state.phase),
    );
    await settle();
  };

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'wc-'));
    const executablePath = join(directory, 'synthetic-executable');
    await writeFile(executablePath, 'synthetic process boundary; never executed');
    config = {
      executablePath,
      executableSha256: createHash('sha256')
        .update('synthetic process boundary; never executed')
        .digest('hex'),
      storeRoot: directory,
      maxReceivers: 4,
    };
    const id = randomUUID();
    binding = {
      ...owner,
      accountId: id,
      label: 'Synthetic personal',
      timeZone: 'Asia/Singapore',
      storePath: join(directory, id),
    };
    registry = new RegistryFixture();
    jest.spyOn(pool, 'connect').mockImplementation(async () => registry.client as PoolClient);
    registry.rows.set(id, {
      binding,
      registered: true,
      authenticated: false,
      state: { accountId: id, phase: 'idle', desiredRunning: false, verifiedConnected: false },
    });
    revoked = false;
    backgroundRevoked = false;
    expectShutdownFailure = false;
    allowPersonalAccountCreation = true;
    companyAccount = false;
    companyPairingAllowed = true;
    verifyConnectedIdentity = jest.fn<Promise<void>, [WhatsAppBinding, PoolClient]>(
      async () => undefined,
    );
    authorizeBackground = jest.fn<Promise<void>, [WhatsAppBinding, PoolClient]>(async () => {
      if (backgroundRevoked) throw new FoundationError('WHATSAPP_OWNER_UNAVAILABLE');
    });
    capture = jest.fn(async (_binding, authorize) => {
      await authorize(registry.client);
      return captureResponse();
    });
    report = jest.fn();
    child = syntheticChild();
    jest.spyOn(receiver, 'spawnWhatsAppReceiver').mockReturnValue(child);
    jest.spyOn(receiver, 'stopWhatsAppReceiver').mockImplementation(async () => {
      child.emit('close', 0, null);
    });
    connections = new WhatsAppConnections(
      {
        pool,
        receiverPool,
        config,
        operatorBindings: () => [],
        authorizeBackground,
        capture,
        reportFailure: report,
        verifyConnectedIdentity,
      },
      registry,
    );
    app = express();
    app.use(express.json());
    app.use(
      '/whatsapp',
      createWhatsAppConnectionRouter({
        connections,
        get allowPersonalAccountCreation() {
          return allowPersonalAccountCreation;
        },
        publicOrigin: origin,
        requireAuth(req, res, next) {
          if (!req.get('x-test-user')) {
            res.status(401).end();
            return;
          }
          next();
        },
        async context(req) {
          await check(registry.client);
          return { tenantId: owner.tenantId, riverUserId: req.get('x-test-user')! };
        },
        authorizeWrite: async () => check(registry.client),
        isCompanyAccount: async () => companyAccount,
        canPairCompanyAccount: async () => companyPairingAllowed,
        reportFailure: report,
      }),
    );
  });
  afterEach(async () => {
    revoked = false;
    if (expectShutdownFailure)
      // Teardown verifies the explicitly selected shutdown-failure fixture for each test.
      // eslint-disable-next-line jest/no-standalone-expect
      await expect(connections.shutdown()).rejects.toMatchObject({
        code: 'WHATSAPP_CONNECTION_STOP_FAILED',
      });
    else await connections.shutdown();
    jest.useRealTimers();
    jest.restoreAllMocks();
    await rm(directory, { recursive: true, force: true });
  });
  afterAll(async () => {
    await pool.end();
    await receiverPool.end();
  });

  test('GET and constructing service never start or connect a phone', async () => {
    expect(await connections.state(owner, binding.accountId)).toMatchObject({
      phase: 'idle',
      verifiedConnected: false,
    });
    expect(receiver.spawnWhatsAppReceiver).not.toHaveBeenCalled();
    expect(capture).not.toHaveBeenCalled();
  });
  test('provider account selection is tenant-scoped and auth observation is read-only', async () => {
    const otherTenantBinding = {
      ...binding,
      tenantId: 'another-tenant',
      accountId: randomUUID(),
      storePath: join(config.storeRoot, randomUUID()),
      label: 'Other tenant account',
    };
    registry.rows.set(otherTenantBinding.accountId, {
      binding: otherTenantBinding,
      registered: true,
      authenticated: true,
      state: {
        accountId: otherTenantBinding.accountId,
        phase: 'stopped',
        desiredRunning: false,
        verifiedConnected: false,
      },
    });
    await mkdir(binding.storePath);
    const canonicalStorePath = await realpath(binding.storePath);
    const implementation = (
      file: string,
      args: readonly string[],
      options: childProcess.ExecFileOptions,
      callback: (error: Error | null, stdout: string, stderr: string) => void,
    ) => {
      expect(file).toBe(config.executablePath);
      expect(args).toEqual(receiver.providerStatusArguments(canonicalStorePath));
      expect(options.shell).toBe(false);
      expect(options.env).not.toHaveProperty('DATABASE_URL');
      callback(null, '{"authenticated":true,"linked_jid":"60164154938@s.whatsapp.net"}', '');
      return new childProcess.ChildProcess();
    };
    const execFile = jest
      .spyOn(childProcess, 'execFile')
      .mockImplementation(implementation as typeof childProcess.execFile);

    await expect(connections.listProviderAccounts(owner.tenantId)).resolves.toEqual([
      { accountId: binding.accountId, label: binding.label },
    ]);
    await expect(
      connections.readProviderAuthStatus('another-tenant', binding.accountId),
    ).rejects.toMatchObject({ code: 'WHATSAPP_ACCOUNT_NOT_FOUND' });
    expect(execFile).not.toHaveBeenCalled();

    await expect(
      connections.readProviderAuthStatus(owner.tenantId, binding.accountId),
    ).resolves.toContain('60164154938@s.whatsapp.net');
    expect(execFile).toHaveBeenCalledTimes(1);
  });
  test('validates actual executable hash before enabling receiver', async () => {
    await receiver.verifyWhatsAppExecutable(config);
    await expect(
      receiver.verifyWhatsAppExecutable({ ...config, executableSha256: '0'.repeat(64) }),
    ).rejects.toThrow('PIN_INVALID');
    await expect(
      receiver.verifyWhatsAppExecutable({ ...config, executablePath: 'relative' }),
    ).rejects.toThrow('CONFIG_INVALID');
    expect(receiver.spawnWhatsAppReceiver).not.toHaveBeenCalled();
  });
  test('rejects registered account directory redirected to another account', async () => {
    const target = join(directory, 'other-account');
    await mkdir(target);
    await mkdir(join(binding.storePath, '..'), { recursive: true });
    await symlink(target, binding.storePath, process.platform === 'win32' ? 'junction' : 'dir');
    await expect(connections.connect(owner, binding.accountId, check)).rejects.toThrow(
      'CONNECTION_STORE_INVALID',
    );
    expect(receiver.spawnWhatsAppReceiver).not.toHaveBeenCalled();
    expect(registry.finishCount).toBe(1);
  });
  test('managed root/UUID starts with its exact store and retains DB owner scope', async () => {
    expect(binding.storePath).toBe(join(config.storeRoot, binding.accountId));
    await expect(
      connections.connect({ ...owner, riverUserId: 'other-owner' }, binding.accountId, check),
    ).rejects.toThrow('ACCOUNT_NOT_FOUND');
    expect(receiver.spawnWhatsAppReceiver).not.toHaveBeenCalled();
    await connections.connect(owner, binding.accountId, check);
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledWith(config, binding.storePath, true);
  });
  test('company line start carries the live assignment handover permission', async () => {
    const assignee = { ...owner, riverUserId: 'replacement-user' };
    const assignedBinding: WhatsAppBinding = {
      ...binding,
      ...assignee,
      companyLine: true,
    };
    connections = new WhatsAppConnections(
      {
        pool,
        receiverPool,
        config,
        operatorBindings: () => [],
        resolveBinding: async (requestedOwner, accountId) => {
          if (
            accountId !== binding.accountId ||
            requestedOwner.tenantId !== assignee.tenantId ||
            requestedOwner.riverUserId !== assignee.riverUserId
          )
            throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
          return assignedBinding;
        },
        authorizeBackground: async () => {},
        capture,
        reportFailure: report,
      },
      registry,
    );

    await connections.connect(assignee, binding.accountId, check);

    expect(registry.companyLineHandoverEnables).toEqual([true]);
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledWith(config, binding.storePath, true);
  });
  test('first use of an unregistered assigned company line pairs before starting sync', async () => {
    await mkdir(binding.storePath, { recursive: true });
    const assignedBinding: WhatsAppBinding = { ...binding, companyLine: true };
    registry.rows.get(binding.accountId)!.binding = assignedBinding;
    registry.rows.get(binding.accountId)!.registered = false;
    connections = new WhatsAppConnections(
      {
        pool,
        receiverPool,
        config,
        operatorBindings: () => [],
        resolveBinding: async () => {
          throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
        },
        resolvePairingBinding: async (requestedOwner, accountId) => {
          if (
            accountId !== assignedBinding.accountId ||
            requestedOwner.tenantId !== owner.tenantId ||
            requestedOwner.riverUserId !== owner.riverUserId
          )
            throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
          return assignedBinding;
        },
        authorizeBackground: async () => {},
        capture,
        reportFailure: report,
      },
      registry,
    );

    await connections.connect(owner, binding.accountId, check);

    expect(registry.companyLineHandoverEnables).toEqual([true]);
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenLastCalledWith(
      config,
      binding.storePath,
      true,
    );
    event('qr_code', { code: 'synthetic-company-line-QR' });
    await settle();
    expect(await connections.state(owner, binding.accountId)).toMatchObject({
      phase: 'pairing',
      qrCode: 'synthetic-company-line-QR',
      verifiedConnected: false,
    });

    event('connected');
    await waitFor(() => jest.mocked(receiver.spawnWhatsAppReceiver).mock.calls.length === 2);
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenLastCalledWith(
      config,
      binding.storePath,
      false,
    );
    expect(registry.rows.get(binding.accountId)!.authenticated).toBe(true);
    event('connected');
    await waitFor(() => registry.rows.get(binding.accountId)!.state.phase === 'connected');
    await expect(connections.assertReady(assignedBinding)).rejects.toThrow('ACCOUNT_NOT_FOUND');
  });
  test('old managed ownerHash/UUID path is rejected without rewriting the binding', async () => {
    jest.replaceProperty(process, 'platform', 'linux');
    const hash = createHash('sha256')
      .update(JSON.stringify([owner.tenantId, owner.riverUserId]))
      .digest('hex');
    const original = join(directory, hash, binding.accountId);
    binding.storePath = original;
    await expect(connections.connect(owner, binding.accountId, check)).rejects.toThrow(
      'CONNECTION_STORE_INVALID',
    );
    expect(binding.storePath).toBe(original);
    expect(receiver.spawnWhatsAppReceiver).not.toHaveBeenCalled();
    expect(registry.finishCount).toBe(1);
  });
  test('existing long managed store fails with bounded socket code before subprocess', async () => {
    jest.replaceProperty(process, 'platform', 'win32');
    binding.storePath = socketStore(199);
    const original = binding.storePath;
    await expect(connections.connect(owner, binding.accountId, check)).rejects.toThrow(
      new FoundationError('WHATSAPP_CONNECTION_SOCKET_PATH_TOO_LONG'),
    );
    expect(binding.storePath).toBe(original);
    expect(receiver.spawnWhatsAppReceiver).not.toHaveBeenCalled();
    expect(registry.lock).toBe(false);
    expect((await connections.state(owner, binding.accountId)).errorCode).toBe(
      'WHATSAPP_CONNECTION_SOCKET_PATH_TOO_LONG',
    );
  });
  test('genuine connected event alone verifies reception and triggers strict capture; QR never logged', async () => {
    const get = jest.spyOn(registry, 'get');
    await connections.connect(owner, binding.accountId, check);
    event('qr_code', { code: 'synthetic-secret-QR' });
    await settle();
    expect(await connections.state(owner, binding.accountId)).toMatchObject({
      phase: 'pairing',
      qrCode: 'synthetic-secret-QR',
      verifiedConnected: false,
    });
    expect(capture).not.toHaveBeenCalled();
    event('connected');
    await waitFor(() =>
      jest.mocked(receiver.spawnWhatsAppReceiver).mock.calls.some((args) => args[2] === false),
    );
    expect(await connections.state(owner, binding.accountId)).toMatchObject({
      phase: 'reconnecting',
      verifiedConnected: false,
    });
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenLastCalledWith(
      config,
      binding.storePath,
      false,
    );
    event('connected');
    await settle();
    expect(await connections.state(owner, binding.accountId)).toMatchObject({
      phase: 'connected',
      verifiedConnected: true,
    });
    expect((await connections.state(owner, binding.accountId)).qrCode).toBeUndefined();
    expect(capture).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith(binding, registry.client);
    expect(JSON.stringify(report.mock.calls)).not.toContain('synthetic-secret-QR');
  });
  test('records reconnect replay and archive capture while leaving coverage explicitly unverified', async () => {
    await connections.connect(owner, binding.accountId, check);
    await receiveConnected();
    await waitFor(() => capture.mock.calls.length === 1);
    await capture.mock.results[0].value;
    await settle();

    event('disconnected');
    await waitFor(
      () => registry.rows.get(binding.accountId)!.state.recovery?.status === 'gap_detected',
    );
    const disconnectedAt = registry.rows.get(binding.accountId)!.state.recovery?.disconnectedAt;
    event('disconnected');
    await settle();
    expect(registry.rows.get(binding.accountId)!.state.recovery?.disconnectedAt).toBe(
      disconnectedAt,
    );
    event('offline_sync_preview', {
      total: 9,
      messages: 6,
      receipts: 1,
      notifications: 1,
      app_data_changes: 1,
    });
    event('offline_sync_completed', { count: 8 });
    await waitFor(
      () => registry.rows.get(binding.accountId)!.state.recovery?.status === 'replay_received',
    );

    capture.mockResolvedValueOnce({
      captured: 4,
      reconciled: 1,
      sourceCursor: 183,
      source: 'local_wacli_store',
    });
    event('connected');
    await waitFor(
      () => registry.rows.get(binding.accountId)!.state.recovery?.status === 'archive_captured',
    );

    expect(registry.rows.get(binding.accountId)!.state.recovery).toMatchObject({
      status: 'archive_captured',
      coverage: 'unverified',
      offlineSyncCount: 8,
      offlineSyncPreview: { total: 9, messages: 6 },
      archiveCapture: { captured: 4, reconciled: 1, sourceCursor: 183 },
    });
  });
  test('continues archive capture after reconnect when offline replay completion is missing', async () => {
    await connections.connect(owner, binding.accountId, check);
    await receiveConnected();
    await waitFor(() => capture.mock.calls.length === 1);
    await capture.mock.results[0].value;
    await settle();

    event('disconnected');
    await waitFor(
      () => registry.rows.get(binding.accountId)!.state.recovery?.status === 'gap_detected',
    );
    event('connected');
    await waitFor(() =>
      jest.mocked(receiver.spawnWhatsAppReceiver).mock.calls.some((args) => args[2] === false),
    );
    event('connected');
    await waitFor(() => registry.rows.get(binding.accountId)!.state.phase === 'connected');
    await waitFor(() => capture.mock.calls.length >= 2);
    await settle();

    expect(registry.rows.get(binding.accountId)!.state.recovery).toMatchObject({
      status: 'replay_pending',
      coverage: 'unverified',
    });
  });
  test('late replay completion triggers a reconciliation capture after normal capture resumed', async () => {
    await connections.connect(owner, binding.accountId, check);
    await receiveConnected();
    await waitFor(() => capture.mock.calls.length === 1);
    await capture.mock.results[0].value;
    await settle();

    event('disconnected');
    await waitFor(
      () => registry.rows.get(binding.accountId)!.state.recovery?.status === 'gap_detected',
    );
    event('connected');
    await waitFor(() =>
      jest.mocked(receiver.spawnWhatsAppReceiver).mock.calls.some((args) => args[2] === false),
    );
    event('connected');
    await waitFor(() => registry.rows.get(binding.accountId)!.state.phase === 'connected');
    await waitFor(() => capture.mock.calls.length >= 2);
    expect(registry.rows.get(binding.accountId)!.state.recovery?.status).toBe('replay_pending');

    capture.mockResolvedValueOnce({
      captured: 2,
      reconciled: 1,
      sourceCursor: 17,
      source: 'local_wacli_store',
    });
    event('offline_sync_completed', { count: 0 });
    await waitFor(
      () => registry.rows.get(binding.accountId)!.state.recovery?.status === 'archive_captured',
    );
    expect(registry.rows.get(binding.accountId)!.state.recovery).toMatchObject({
      status: 'archive_captured',
      coverage: 'unverified',
      offlineSyncCount: 0,
      archiveCapture: { captured: 2, reconciled: 1, sourceCursor: 17 },
    });
  });
  test('keeps replay metadata when completion arrives before connection and preview follows it', async () => {
    await connections.connect(owner, binding.accountId, check);
    await receiveConnected();
    await waitFor(() => capture.mock.calls.length === 1);

    event('disconnected');
    await waitFor(
      () => registry.rows.get(binding.accountId)!.state.recovery?.status === 'gap_detected',
    );
    event('offline_sync_completed', { count: 3 });
    await waitFor(
      () => registry.rows.get(binding.accountId)!.state.recovery?.status === 'replay_received',
    );
    event('offline_sync_preview', {
      total: 4,
      messages: 3,
      receipts: 1,
      notifications: 0,
      app_data_changes: 0,
    });
    await waitFor(
      () => registry.rows.get(binding.accountId)!.state.recovery?.status === 'replay_announced',
    );

    capture.mockResolvedValueOnce({
      captured: 3,
      reconciled: 0,
      sourceCursor: 19,
      source: 'local_wacli_store',
    });
    event('connected');
    await waitFor(() =>
      jest.mocked(receiver.spawnWhatsAppReceiver).mock.calls.some((args) => args[2] === false),
    );
    event('connected');
    await waitFor(
      () => registry.rows.get(binding.accountId)!.state.recovery?.status === 'archive_captured',
    );

    expect(registry.rows.get(binding.accountId)!.state.recovery).toMatchObject({
      status: 'archive_captured',
      coverage: 'unverified',
      offlineSyncCount: 3,
      offlineSyncPreview: { total: 4, messages: 3 },
      archiveCapture: { captured: 3, reconciled: 0, sourceCursor: 19 },
    });
  });
  test('duplicate Start is blocked and multiworker lock cannot spawn a second process', async () => {
    await connections.connect(owner, binding.accountId, check);
    await expect(connections.connect(owner, binding.accountId, check)).rejects.toThrow(
      'CONNECTION_RUNNING',
    );
    const other = new WhatsAppConnections(
      {
        pool,
        receiverPool,
        config,
        operatorBindings: () => [],
        authorizeBackground: async () => {},
        capture,
        reportFailure: report,
      },
      registry,
    );
    await expect(other.connect(owner, binding.accountId, check)).rejects.toThrow(
      'CONNECTION_RUNNING',
    );
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledTimes(1);
    await other.shutdown();
  });
  test('requires a separate bounded receiver pool; capacity rejects without main-pool reads or extra spawn', async () => {
    expect(
      () =>
        new WhatsAppConnections(
          {
            pool,
            receiverPool: pool,
            config,
            operatorBindings: () => [],
            authorizeBackground: async () => {},
            capture,
            reportFailure: report,
          },
          registry,
        ),
    ).toThrow('CONFIG_INVALID');
    const limited = new WhatsAppConnections(
      {
        pool,
        receiverPool,
        config: { ...config, maxReceivers: 1 },
        operatorBindings: () => [],
        authorizeBackground: async () => {},
        capture,
        reportFailure: report,
      },
      registry,
    );
    const mainConnect = jest.spyOn(pool, 'connect');
    const second = { ...binding, accountId: randomUUID(), storePath: join(directory, 'second') };
    registry.rows.set(second.accountId, {
      binding: second,
      registered: true,
      authenticated: false,
      state: {
        accountId: second.accountId,
        phase: 'idle',
        desiredRunning: false,
        verifiedConnected: false,
      },
    });
    await limited.connect(owner, binding.accountId, check);
    const connectsAfterFirstReceiver = mainConnect.mock.calls.length;
    await expect(limited.connect(owner, second.accountId, check)).rejects.toThrow(
      'CONNECTION_CAPACITY',
    );
    expect(connectsAfterFirstReceiver).toBeGreaterThan(0);
    expect(mainConnect).toHaveBeenCalledTimes(connectsAfterFirstReceiver);
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledTimes(1);
    await limited.shutdown();
  });
  test('actual unavailable dedicated pool fails boundedly without touching main auth pool', async () => {
    const mainConnect = jest.spyOn(pool, 'connect');
    const realRegistry = new WhatsAppConnectionRegistry(pool, directory, receiverPool);
    await expect(realRegistry.claim(binding, check)).rejects.toThrow(
      'WHATSAPP_CONNECTION_RECEIVER_POOL_UNAVAILABLE',
    );
    expect(mainConnect).not.toHaveBeenCalled();
    expect(receiver.spawnWhatsAppReceiver).not.toHaveBeenCalled();
  });
  test('sender readiness requires ownership and actual connected observation', async () => {
    await expect(connections.assertReady(binding)).rejects.toThrow('NOT_READY');
    await connections.connect(owner, binding.accountId, check);
    await receiveConnected();
    await connections.assertReady(binding);
    await expect(
      connections.assertReady({ ...binding, riverUserId: 'wrong-user' }),
    ).rejects.toThrow('ACCOUNT_NOT_FOUND');
    await connections.disconnect(owner, binding.accountId, check);
    await expect(connections.assertReady(binding)).rejects.toThrow('NOT_READY');
  });
  test('company policy resumes an authenticated receiver without QR or a signed-in user', async () => {
    registry.rows.get(binding.accountId)!.authenticated = true;
    revoked = true;
    await connections.resumeCompanyReceiver(owner.tenantId, binding.accountId);
    expect(registry.rows.get(binding.accountId)!.state.desiredRunning).toBe(true);
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledWith(config, binding.storePath, false);
    expect(registry.companyLineHandoverEnables).toEqual([true]);
    await connections.resumeCompanyReceiver(owner.tenantId, binding.accountId);
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledTimes(1);
  });

  test('company policy never initiates unattended pairing for an unauthenticated phone', async () => {
    await expect(
      connections.resumeCompanyReceiver(owner.tenantId, binding.accountId),
    ).rejects.toMatchObject({ code: 'WHATSAPP_CONNECTION_STOPPED' });
    expect(receiver.spawnWhatsAppReceiver).not.toHaveBeenCalled();
    expect(registry.rows.get(binding.accountId)!.state.desiredRunning).toBe(false);
  });

  test('resumes an authenticated private receiver without pairing and rejects missing auth', async () => {
    const row = registry.rows.get(binding.accountId)!;
    row.authenticated = true;
    row.state = {
      accountId: binding.accountId,
      phase: 'stopped',
      desiredRunning: false,
      verifiedConnected: false,
      lastConnectedAt: new Date().toISOString(),
    };
    await connections.resumePrivateReceiving(owner, binding.accountId, check);
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenLastCalledWith(
      config,
      binding.storePath,
      false,
    );
    await receiveConnected();
    await connections.disconnect(owner, binding.accountId, check);
    expect(registry.rows.get(binding.accountId)!.state).toMatchObject({
      phase: 'stopped',
      desiredRunning: false,
    });
    await connections.resumePrivateReceiving(owner, binding.accountId, check);
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledTimes(2);
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenLastCalledWith(
      config,
      binding.storePath,
      false,
    );

    await connections.disconnect(owner, binding.accountId, check);
    row.authenticated = false;
    await expect(
      connections.resumePrivateReceiving(owner, binding.accountId, check),
    ).rejects.toMatchObject({ code: 'WHATSAPP_CONNECTION_AUTH_REQUIRED' });
    expect(registry.rows.get(binding.accountId)!.state.desiredRunning).toBe(false);
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledTimes(2);
  });

  test('company policy resumes only after current background authorization succeeds', async () => {
    registry.rows.get(binding.accountId)!.authenticated = true;
    backgroundRevoked = true;
    await expect(
      connections.resumeCompanyReceiver(owner.tenantId, binding.accountId),
    ).rejects.toMatchObject({ code: 'WHATSAPP_OWNER_UNAVAILABLE' });
    expect(receiver.spawnWhatsAppReceiver).not.toHaveBeenCalled();
    expect(registry.rows.get(binding.accountId)!.state.desiredRunning).toBe(false);
  });

  test('legacy personal binding pairs only on explicit connect and recovers after authentication', async () => {
    await mkdir(binding.storePath, { recursive: true });
    const row = registry.rows.get(binding.accountId)!;
    row.registered = false;
    const construct = () =>
      new WhatsAppConnections(
        {
          pool,
          receiverPool,
          config,
          operatorBindings: () => [binding],
          authorizeBackground: async () => {},
          capture,
          reportFailure: report,
        },
        registry,
      );
    connections = construct();
    expect(receiver.spawnWhatsAppReceiver).not.toHaveBeenCalled();
    await expect(connections.state(owner, binding.accountId)).resolves.toMatchObject({
      phase: 'idle',
      verifiedConnected: false,
    });
    expect(receiver.spawnWhatsAppReceiver).not.toHaveBeenCalled();
    await connections.connect(owner, binding.accountId, check);
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenLastCalledWith(
      config,
      binding.storePath,
      true,
    );
    expect(row.authenticated).toBe(false);
    event('qr_code', { code: 'synthetic-personal-QR' });
    await settle();
    expect(await connections.state(owner, binding.accountId)).toMatchObject({
      phase: 'pairing',
      qrCode: 'synthetic-personal-QR',
      verifiedConnected: false,
    });
    event('connected');
    await waitFor(() => jest.mocked(receiver.spawnWhatsAppReceiver).mock.calls.length === 2);
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenLastCalledWith(
      config,
      binding.storePath,
      false,
    );
    expect(row.authenticated).toBe(true);
    event('connected');
    await waitFor(() => row.state.phase === 'connected');
    await connections.assertReady(binding);
    await connections.shutdown();
    expect(await registry.recoverable()).toEqual([row]);
    connections = construct();
    await connections.recover();
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledTimes(3);
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenLastCalledWith(
      config,
      binding.storePath,
      false,
    );
  });
  test('receiver lease heartbeat continues while provider event authorization is pending', async () => {
    const gate = barrier();
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    verifyConnectedIdentity.mockImplementationOnce(async () => gate.wait);
    await connections.connect(owner, binding.accountId, check);
    const previousHeartbeats = registry.heartbeatCount;
    event('connected');
    await waitFor(() => verifyConnectedIdentity.mock.calls.length === 1);

    await jest.advanceTimersByTimeAsync(5000);
    await settle();
    expect(registry.heartbeatCount).toBeGreaterThan(previousHeartbeats);
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledTimes(1);

    gate.release();
    await waitFor(() => jest.mocked(receiver.spawnWhatsAppReceiver).mock.calls.length === 2);
    event('connected');
    await waitFor(() => registry.rows.get(binding.accountId)!.state.phase === 'connected');
  });
  test('stalled background authorization is bounded while lease renewal remains independent', async () => {
    const gate = barrier();
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    capture.mockImplementation(async () => undefined);
    await connections.connect(owner, binding.accountId, check);
    await receiveConnected();
    const previousHeartbeats = registry.heartbeatCount;
    authorizeBackground.mockImplementationOnce(async () => gate.wait);

    await jest.advanceTimersByTimeAsync(5000);
    await settle();
    expect(registry.heartbeatCount).toBeGreaterThan(previousHeartbeats);
    await jest.advanceTimersByTimeAsync(10000);
    await waitFor(() => registry.rows.get(binding.accountId)!.state.phase === 'stopped');
    expect(registry.lock).toBe(false);
    gate.release();
  });
  test('a stalled provider event authorization times out and cannot mutate state after stop', async () => {
    const gate = barrier();
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    await connections.connect(owner, binding.accountId, check);
    await receiveConnected();
    authorizeBackground.mockImplementationOnce(async () => gate.wait);

    event('connected');
    await waitFor(() => authorizeBackground.mock.calls.length > 0);
    await jest.advanceTimersByTimeAsync(10000);
    await waitFor(() => registry.rows.get(binding.accountId)!.state.phase === 'stopped');

    expect(report).toHaveBeenCalledWith('WHATSAPP_CONNECTION_EVENT_TIMEOUT');
    expect(registry.lock).toBe(false);
    gate.release();
    await settle();
    expect(registry.rows.get(binding.accountId)!.state.phase).toBe('stopped');
    expect(registry.rows.get(binding.accountId)!.state.verifiedConnected).toBe(false);
  });
  test('stalled startup authorization releases a claimed receiver lease before spawning', async () => {
    let releaseGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    let checks = 0;
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    const connecting = connections.connect(owner, binding.accountId, async () => {
      checks++;
      if (checks === 4) await gate;
    });
    const outcome = connecting.then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    await waitFor(() => checks === 4);
    await jest.advanceTimersByTimeAsync(10000);
    await expect(outcome).resolves.toMatchObject({
      ok: false,
      error: { code: 'WHATSAPP_CONNECTION_AUTHORIZATION_TIMEOUT' },
    });
    expect(receiver.spawnWhatsAppReceiver).not.toHaveBeenCalled();
    expect(registry.lock).toBe(false);
    releaseGate();
  });
  test('confirmed child exit waits for the in-flight capture before releasing its lease', async () => {
    const gate = barrier();
    capture.mockImplementationOnce(async () => {
      await gate.wait;
      return captureResponse(41);
    });
    await connections.connect(owner, binding.accountId, check);
    await receiveConnected();
    await waitFor(() => capture.mock.calls.length === 1);
    expect(registry.lock).toBe(true);

    let disconnected = false;
    const stopping = connections.disconnect(owner, binding.accountId, check).then(() => {
      disconnected = true;
    });
    await settle();
    expect(disconnected).toBe(false);
    expect(registry.lock).toBe(true);
    gate.release();
    await stopping;

    expect(registry.lock).toBe(false);
    expect(registry.rows.get(binding.accountId)!.state.desiredRunning).toBe(false);
    expect(registry.rows.get(binding.accountId)!.state.capture).toMatchObject({
      phase: 'idle',
      sourceCursor: 41,
    });
  });
  test('shutdown waits for the current capture and persists the final drained cursor', async () => {
    const gate = barrier();
    capture.mockImplementationOnce(async () => {
      await gate.wait;
      return captureResponse(41);
    });
    await connections.connect(owner, binding.accountId, check);
    await receiveConnected();
    await waitFor(() => capture.mock.calls.length === 1);

    let completed = false;
    const shuttingDown = connections.shutdown().then(() => {
      completed = true;
    });
    await settle();
    expect(completed).toBe(false);
    expect(registry.lock).toBe(true);

    gate.release();
    await shuttingDown;

    expect(capture).toHaveBeenCalledTimes(2);
    expect(registry.rows.get(binding.accountId)!.state.capture).toMatchObject({
      phase: 'drained',
      sourceCursor: 41,
    });
    expect(registry.rows.get(binding.accountId)!.state.capture?.completedAt).toEqual(
      expect.any(String),
    );
    expect(registry.lock).toBe(false);
  });
  test('shutdown waits for an in-flight capture before releasing the receiver lease', async () => {
    const gate = barrier();
    capture.mockImplementationOnce(async () => gate.wait);
    await connections.connect(owner, binding.accountId, check);
    await receiveConnected();
    await waitFor(() => capture.mock.calls.length === 1);

    let closed = false;
    const shutdown = connections.shutdown().then(() => {
      closed = true;
    });
    await waitFor(() => jest.mocked(receiver.stopWhatsAppReceiver).mock.calls.length === 1);
    await settle();
    expect(closed).toBe(false);
    expect(registry.lock).toBe(true);

    gate.release();
    await shutdown;
    expect(closed).toBe(true);
    expect(registry.lock).toBe(false);
  });
  test('shutdown capture drain has a bounded timeout and reports it without releasing the lease', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    const gate = barrier();
    capture.mockImplementationOnce(async () => gate.wait);
    await connections.connect(owner, binding.accountId, check);
    await receiveConnected();
    await waitFor(() => capture.mock.calls.length === 1);

    const outcome = connections.shutdown().then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    await waitFor(() => jest.mocked(receiver.stopWhatsAppReceiver).mock.calls.length === 1);
    await jest.advanceTimersByTimeAsync(10000);
    await settle();

    await expect(outcome).resolves.toMatchObject({
      ok: false,
      error: { code: 'WHATSAPP_CONNECTION_STOP_FAILED' },
    });
    expect(report).toHaveBeenCalledWith('WHATSAPP_CONNECTION_CAPTURE_DRAIN_TIMEOUT');
    expect(registry.lock).toBe(true);

    gate.release();
    await settle();
    await jest.advanceTimersByTimeAsync(5000);
    await waitFor(() => registry.lock === false);
  });
  test('a failed process stop is retried and releases the lease only after a later close', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    await connections.connect(owner, binding.accountId, check);
    await receiveConnected();
    const stop = jest.mocked(receiver.stopWhatsAppReceiver);
    stop.mockClear();
    stop.mockRejectedValueOnce(new FoundationError('WHATSAPP_CONNECTION_STOP_FAILED'));
    stop.mockImplementationOnce(async () => closeSyntheticChild(child));

    await expect(connections.disconnect(owner, binding.accountId, check)).rejects.toMatchObject({
      code: 'WHATSAPP_CONNECTION_STOP_FAILED',
    });
    expect(stop).toHaveBeenCalledTimes(1);
    expect(registry.lock).toBe(true);

    await jest.advanceTimersByTimeAsync(5000);
    await waitFor(() => registry.rows.get(binding.accountId)!.state.phase === 'stopped');
    expect(stop).toHaveBeenCalledTimes(2);
    expect(registry.lock).toBe(false);
  });
  test('unexpected exit keeps authenticated consent and recovery starts a replacement', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    await connections.connect(owner, binding.accountId, check);
    await receiveConnected();
    const previousSpawns = jest.mocked(receiver.spawnWhatsAppReceiver).mock.calls.length;
    closeSyntheticChild(child);
    await waitFor(() => registry.rows.get(binding.accountId)!.state.phase === 'stopped');
    expect(registry.rows.get(binding.accountId)!.state.desiredRunning).toBe(true);
    expect(await registry.recoverable()).toHaveLength(1);

    await connections.recover();
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledTimes(previousSpawns);
    await jest.advanceTimersByTimeAsync(10000);
    await waitFor(
      () => jest.mocked(receiver.spawnWhatsAppReceiver).mock.calls.length === previousSpawns + 1,
    );
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledTimes(previousSpawns + 1);
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenLastCalledWith(
      config,
      binding.storePath,
      false,
    );
  });
  test('lost lease connection keeps authenticated consent and recovery starts a replacement', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    await connections.connect(owner, binding.accountId, check);
    await receiveConnected();
    const previousSpawns = jest.mocked(receiver.spawnWhatsAppReceiver).mock.calls.length;

    registry.client.emit('error', new Error('synthetic lease connection loss'));
    await waitFor(() => registry.rows.get(binding.accountId)!.state.phase === 'stopped');
    expect(registry.rows.get(binding.accountId)!.state).toMatchObject({
      desiredRunning: true,
      errorCode: 'WHATSAPP_CONNECTION_LEASE_LOST',
    });
    expect(await registry.recoverable()).toHaveLength(1);

    await connections.recover();
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledTimes(previousSpawns);
    await jest.advanceTimersByTimeAsync(10000);
    await waitFor(
      () => jest.mocked(receiver.spawnWhatsAppReceiver).mock.calls.length === previousSpawns + 1,
    );
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledTimes(previousSpawns + 1);
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenLastCalledWith(
      config,
      binding.storePath,
      false,
    );
  });
  test('keeps disconnected and stale authenticated receivers for provider-side reconnection', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    const receiverChild = syntheticChild();
    jest
      .mocked(receiver.spawnWhatsAppReceiver)
      .mockReturnValueOnce(child)
      .mockReturnValue(receiverChild);
    await connections.recover();
    await connections.connect(owner, binding.accountId, check);
    await receiveConnected(receiverChild);
    const previousSpawns = jest.mocked(receiver.spawnWhatsAppReceiver).mock.calls.length;

    event('disconnected', undefined, receiverChild);
    await waitFor(() => registry.rows.get(binding.accountId)!.state.phase === 'reconnecting');
    await jest.advanceTimersByTimeAsync(300000);
    expect(registry.rows.get(binding.accountId)!.state).toMatchObject({
      desiredRunning: true,
      phase: 'reconnecting',
      verifiedConnected: false,
    });
    expect(jest.mocked(receiver.spawnWhatsAppReceiver)).toHaveBeenCalledTimes(previousSpawns);
    event('connected', undefined, receiverChild);
    await waitFor(() => registry.rows.get(binding.accountId)!.state.phase === 'connected');
    expect(jest.mocked(receiver.spawnWhatsAppReceiver)).toHaveBeenCalledTimes(previousSpawns);
    event('stale', undefined, receiverChild);
    await waitFor(() => registry.rows.get(binding.accountId)!.state.phase === 'reconnecting');
    expect(registry.rows.get(binding.accountId)!.state).toMatchObject({
      desiredRunning: true,
      phase: 'reconnecting',
      verifiedConnected: false,
    });
    expect(jest.mocked(receiver.spawnWhatsAppReceiver)).toHaveBeenCalledTimes(previousSpawns);

    event('connected', undefined, receiverChild);
    await waitFor(() => registry.rows.get(binding.accountId)!.state.phase === 'connected');
    expect(registry.rows.get(binding.accountId)!.state).toMatchObject({
      desiredRunning: true,
      phase: 'connected',
      verifiedConnected: true,
    });
    expect(jest.mocked(receiver.spawnWhatsAppReceiver)).toHaveBeenCalledTimes(previousSpawns);
  });
  test('one permanent receiver launch failure does not block another account recovery', async () => {
    const failed = registry.rows.get(binding.accountId)!;
    failed.authenticated = true;
    failed.state.desiredRunning = true;
    jest.mocked(receiver.spawnWhatsAppReceiver).mockImplementationOnce(() => {
      throw new FoundationError('WHATSAPP_CONNECTION_ACCOUNT_POLICY_CHANGED');
    });
    const healthyId = randomUUID();
    const healthyBinding = {
      ...binding,
      accountId: healthyId,
      storePath: join(directory, healthyId),
    };
    await mkdir(healthyBinding.storePath, { recursive: true });
    registry.rows.set(healthyId, {
      binding: healthyBinding,
      registered: true,
      authenticated: true,
      state: {
        accountId: healthyId,
        phase: 'stopped',
        desiredRunning: true,
        verifiedConnected: false,
      },
    });

    await connections.recover();
    expect(await connections.state(owner, binding.accountId)).toMatchObject({
      phase: 'failed',
      desiredRunning: false,
      verifiedConnected: false,
      errorCode: 'WHATSAPP_CONNECTION_ACCOUNT_POLICY_CHANGED',
    });
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledTimes(2);
    event('connected');
    await settle();
    expect(await connections.state(owner, healthyId)).toMatchObject({
      phase: 'connected',
      verifiedConnected: true,
    });
    await request(app)
      .get(`/whatsapp/accounts/${binding.accountId}/connection`)
      .set('x-test-user', owner.riverUserId)
      .expect(200);

    await connections.disconnect(owner, healthyId, check);
    binding.storePath = join(directory, binding.accountId);
    await request(app)
      .post(`/whatsapp/accounts/${binding.accountId}/connect`)
      .set('x-test-user', owner.riverUserId)
      .set('Origin', origin)
      .send({ consent: true })
      .expect(200);
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledTimes(3);
  });
  test('account authorization failure in one claim does not block recovery; bootstrap failure does', async () => {
    const row = registry.rows.get(binding.accountId)!;
    row.authenticated = true;
    row.state.desiredRunning = true;
    backgroundRevoked = true;
    await expect(connections.recover()).resolves.toBeUndefined();
    expect(row.state).toMatchObject({ phase: 'idle', desiredRunning: true });
    expect(report).toHaveBeenCalledWith('WHATSAPP_RECOVERY_CLAIM_FAILED');
    expect(report).toHaveBeenCalledWith('WHATSAPP_OWNER_UNAVAILABLE');
    expect(receiver.spawnWhatsAppReceiver).not.toHaveBeenCalled();
    const authorizationAttempts = authorizeBackground.mock.calls.length;
    await connections.recover();
    expect(authorizeBackground).toHaveBeenCalledTimes(authorizationAttempts);

    backgroundRevoked = false;
    jest.spyOn(registry, 'bootstrap').mockRejectedValueOnce(new Error('private database failure'));
    const fresh = new WhatsAppConnections(
      {
        pool,
        receiverPool,
        config,
        operatorBindings: () => [],
        authorizeBackground: async () => undefined,
        capture,
        reportFailure: report,
      },
      registry,
    );
    await expect(fresh.recover()).rejects.toThrow('private database failure');
    expect(report).toHaveBeenCalledWith('WHATSAPP_RECOVERY_REGISTRY_FAILED');
    await fresh.shutdown();
  });
  test('raw database failure during one account claim fails the pass and reports no database detail', async () => {
    let now = 1000;
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    const row = registry.rows.get(binding.accountId)!;
    row.authenticated = true;
    row.state.desiredRunning = true;
    const claim = jest
      .spyOn(registry, 'claim')
      .mockRejectedValueOnce(new Error('private database failure'));

    try {
      await expect(connections.recover()).rejects.toThrow('private database failure');
      expect(report).toHaveBeenCalledWith('WHATSAPP_RECOVERY_CLAIM_FAILED');
      expect(JSON.stringify(report.mock.calls)).not.toContain('private database failure');
      expect(receiver.spawnWhatsAppReceiver).not.toHaveBeenCalled();
      await expect(connections.recover()).resolves.toBeUndefined();
      expect(claim).toHaveBeenCalledTimes(1);

      now += 10_001;
      await expect(connections.recover()).resolves.toBeUndefined();
      expect(claim).toHaveBeenCalledTimes(2);
      expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledTimes(1);
    } finally {
      clock.mockRestore();
    }
  });
  test('one account owner-resolution failure does not stop recovery of later accounts', async () => {
    const first = registry.rows.get(binding.accountId)!;
    first.authenticated = true;
    first.state.desiredRunning = true;
    const healthyId = randomUUID();
    const healthyBinding: WhatsAppBinding = {
      ...binding,
      accountId: healthyId,
      storePath: join(directory, healthyId),
    };
    await mkdir(healthyBinding.storePath, { recursive: true });
    registry.rows.set(healthyId, {
      binding: healthyBinding,
      registered: true,
      authenticated: true,
      state: {
        accountId: healthyId,
        phase: 'stopped',
        desiredRunning: true,
        verifiedConnected: false,
      },
    });
    connections = new WhatsAppConnections(
      {
        pool,
        receiverPool,
        config,
        operatorBindings: () => [],
        resolveRecoveryBinding: async (_bindings, candidate) => {
          if (candidate.accountId === binding.accountId)
            throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
          return candidate;
        },
        authorizeBackground,
        capture,
        reportFailure: report,
        verifyConnectedIdentity,
      },
      registry,
    );

    await connections.recover();
    expect(report).toHaveBeenCalledWith('WHATSAPP_RECOVERY_ROW_FAILED');
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledTimes(1);
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenLastCalledWith(
      config,
      healthyBinding.storePath,
      false,
    );
  });
  test('recovery list failure reports a fixed safe substage and preserves the failure', async () => {
    jest.spyOn(registry, 'recoverable').mockRejectedValueOnce(new Error('private query detail'));
    await expect(connections.recover()).rejects.toThrow('private query detail');
    expect(report).toHaveBeenCalledWith('WHATSAPP_RECOVERY_LIST_FAILED');
    expect(JSON.stringify(report.mock.calls)).not.toContain('private query detail');
    expect(receiver.spawnWhatsAppReceiver).not.toHaveBeenCalled();
  });
  test('a failed recovery pass backs off and retries after the shared registry returns', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    const bootstrap = jest
      .spyOn(registry, 'bootstrap')
      .mockRejectedValueOnce(new Error('synthetic database outage'))
      .mockResolvedValue(undefined);
    await expect(connections.recover()).rejects.toThrow('synthetic database outage');
    expect(bootstrap).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(9999);
    await connections.recover();
    expect(bootstrap).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(1000);
    await connections.recover();
    expect(bootstrap).toHaveBeenCalledTimes(2);
  });
  test('global recovery failures back off before retrying database reads', async () => {
    let now = 1000;
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    const recoverable = jest
      .spyOn(registry, 'recoverable')
      .mockRejectedValueOnce(new Error('temporary database outage'))
      .mockResolvedValueOnce([]);

    try {
      await expect(connections.recover()).rejects.toThrow('temporary database outage');
      await expect(connections.recover()).resolves.toBeUndefined();
      expect(recoverable).toHaveBeenCalledTimes(1);

      now += 10001;
      await expect(connections.recover()).resolves.toBeUndefined();
      expect(recoverable).toHaveBeenCalledTimes(2);
    } finally {
      clock.mockRestore();
      await connections.shutdown();
    }
  });
  test('recovery reporter failure emits a safe warning and preserves the receiver failure', async () => {
    const row = registry.rows.get(binding.accountId)!;
    row.authenticated = true;
    row.state.desiredRunning = true;
    binding.storePath = join(directory, 'old-owner', binding.accountId);
    const warning = jest.spyOn(process, 'emitWarning').mockImplementation(() => undefined);
    report.mockImplementation(() => {
      throw new Error('private telemetry detail');
    });

    await connections.recover();

    expect(await connections.state(owner, binding.accountId)).toMatchObject({
      phase: 'failed',
      errorCode: 'WHATSAPP_CONNECTION_STORE_INVALID',
    });
    expect(warning).toHaveBeenCalledWith(
      JSON.stringify({
        event: 'leaf_failure_reporter_failed',
        failureCode: 'WHATSAPP_CONNECTION_STORE_INVALID',
      }),
      { code: 'LEAF_FAILURE_REPORTER_FAILED' },
    );
    expect(JSON.stringify(warning.mock.calls)).not.toContain('private telemetry detail');
  });
  test('logout while pairing cancels process and erases QR; no WhatsApp logout command', async () => {
    await connections.connect(owner, binding.accountId, check);
    event('qr_code', { code: 'synthetic-secret' });
    await settle();
    await connections.cancelPairing(owner);
    expect(receiver.stopWhatsAppReceiver).toHaveBeenCalledTimes(1);
    expect(await connections.state(owner, binding.accountId)).toMatchObject({
      phase: 'failed',
      desiredRunning: false,
      verifiedConnected: false,
      errorCode: 'SESSION_INVALID',
    });
    expect((await connections.state(owner, binding.accountId)).qrCode).toBeUndefined();
  });
  test('cancel during auth-to-sync handoff shares process stop and cannot spawn a receiver afterwards', async () => {
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    jest.mocked(receiver.stopWhatsAppReceiver).mockImplementation(async () => blocked);
    await connections.connect(owner, binding.accountId, check);
    event('connected');
    await waitFor(() => jest.mocked(receiver.stopWhatsAppReceiver).mock.calls.length === 1);
    const cancellation = connections.cancelPairing(owner);
    release();
    await cancellation;
    expect(receiver.stopWhatsAppReceiver).toHaveBeenCalledTimes(1);
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledTimes(1);
    expect((await connections.state(owner, binding.accountId)).verifiedConnected).toBe(false);
  });
  test('provider persistence warning cannot be silently presented as healthy reception', async () => {
    await connections.connect(owner, binding.accountId, check);
    event('warning', { code: 'history_download_failed' });
    await settle();
    expect(await connections.state(owner, binding.accountId)).toMatchObject({
      phase: 'failed',
      errorCode: 'WHATSAPP_CONNECTION_PROVIDER_WARNING_HISTORY_DOWNLOAD_FAILED',
    });
    expect(capture).not.toHaveBeenCalled();
  });
  test.each([
    'unhandled_message_payload',
    'app_state_sync_failed',
    'libsignal_diagnostic',
    'encrypted_edit_chat_mismatch',
    'encrypted_edit_decrypt_failed',
    'undecryptable_message',
  ])('%s reports a diagnostic while connected capture continues every 3s', async (warningCode) => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    await connections.connect(owner, binding.accountId, check);
    await receiveConnected();
    const stopCount = jest.mocked(receiver.stopWhatsAppReceiver).mock.calls.length;
    const spawnCount = jest.mocked(receiver.spawnWhatsAppReceiver).mock.calls.length;
    const enable = jest.spyOn(registry, 'enable');
    event('warning', { code: warningCode });
    await settle();
    expect(await connections.state(owner, binding.accountId)).toMatchObject({
      phase: 'connected',
      desiredRunning: true,
      verifiedConnected: true,
    });
    expect(registry.rows.get(binding.accountId)!.authenticated).toBe(true);
    expect(registry.lock).toBe(true);
    expect(report.mock.calls).toEqual([
      [`WHATSAPP_CONNECTION_PROVIDER_WARNING_${warningCode.toUpperCase()}`],
    ]);
    expect(capture).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(2999);
    await settle();
    expect(capture).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(1);
    await settle();
    expect(capture).toHaveBeenCalledTimes(2);
    expect(receiver.stopWhatsAppReceiver).toHaveBeenCalledTimes(stopCount);
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledTimes(spawnCount);
    expect(enable).not.toHaveBeenCalled();
  });
  test.each(['disconnected', 'stream_replaced'])(
    '%s pauses capture; message-local warning never substitutes for provider-confirmed reconnection',
    async (name) => {
      jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
      await connections.connect(owner, binding.accountId, check);
      await receiveConnected();
      const spawnCount = jest.mocked(receiver.spawnWhatsAppReceiver).mock.calls.length;
      event(name);
      event('warning', { code: 'unhandled_message_payload' });
      await settle();
      expect(await connections.state(owner, binding.accountId)).toMatchObject({
        phase: 'reconnecting',
        desiredRunning: true,
        verifiedConnected: false,
      });
      await expect(connections.assertReady(binding)).rejects.toThrow('NOT_READY');
      expect(report).toHaveBeenCalledWith(
        'WHATSAPP_CONNECTION_PROVIDER_WARNING_UNHANDLED_MESSAGE_PAYLOAD',
      );
      jest.advanceTimersByTime(6000);
      await settle();
      expect(capture).toHaveBeenCalledTimes(1);
      child.stderr.emit('data', Buffer.from('Connected.\n'));
      await settle();
      expect((await connections.state(owner, binding.accountId)).verifiedConnected).toBe(false);
      event('offline_sync_completed', { count: 0 });
      event('connected');
      await settle();
      expect(await connections.state(owner, binding.accountId)).toMatchObject({
        phase: 'connected',
        verifiedConnected: true,
      });
      expect(capture).toHaveBeenCalledTimes(2);
      expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledTimes(spawnCount);
    },
  );
  test.each([
    'unhandled_message_payload',
    'app_state_sync_failed',
    'libsignal_diagnostic',
    'encrypted_edit_chat_mismatch',
    'encrypted_edit_decrypt_failed',
    'undecryptable_message',
  ])('%s during pairing never authenticates or captures', async (warningCode) => {
    await connections.connect(owner, binding.accountId, check);
    event('warning', { code: warningCode });
    await settle();
    expect(await connections.state(owner, binding.accountId)).toMatchObject({
      phase: 'pairing',
      desiredRunning: true,
      verifiedConnected: false,
    });
    expect(registry.rows.get(binding.accountId)!.authenticated).toBe(false);
    expect(report).toHaveBeenCalledWith(
      `WHATSAPP_CONNECTION_PROVIDER_WARNING_${warningCode.toUpperCase()}`,
    );
    expect(capture).not.toHaveBeenCalled();
    expect(receiver.stopWhatsAppReceiver).not.toHaveBeenCalled();
  });
  test.each([
    ['warning', 'new_unknown_warning', 'WHATSAPP_CONNECTION_PROVIDER_WARNING_NEW_UNKNOWN_WARNING'],
    [
      'warning',
      'app_state_sync_failed_extra',
      'WHATSAPP_CONNECTION_PROVIDER_WARNING_APP_STATE_SYNC_FAILED_EXTRA',
    ],
    [
      'warning',
      'libsignal_diagnostic_extra',
      'WHATSAPP_CONNECTION_PROVIDER_WARNING_LIBSIGNAL_DIAGNOSTIC_EXTRA',
    ],
    [
      'warning',
      'message_store_failed',
      'WHATSAPP_CONNECTION_PROVIDER_WARNING_MESSAGE_STORE_FAILED',
    ],
    [
      'warning',
      'history_download_failed',
      'WHATSAPP_CONNECTION_PROVIDER_WARNING_HISTORY_DOWNLOAD_FAILED',
    ],
    ['warning', undefined, 'WHATSAPP_CONNECTION_PROVIDER_WARNING_UNSPECIFIED'],
    [
      'warning',
      'unhandled_message_payload_extra',
      'WHATSAPP_CONNECTION_PROVIDER_WARNING_UNHANDLED_MESSAGE_PAYLOAD_EXTRA',
    ],
    [
      'warning',
      'encrypted_edit_chat_mismatch_extra',
      'WHATSAPP_CONNECTION_PROVIDER_WARNING_ENCRYPTED_EDIT_CHAT_MISMATCH_EXTRA',
    ],
    ['error', undefined, 'WHATSAPP_CONNECTION_PROVIDER_FAILED'],
    ['logged_out', undefined, 'WHATSAPP_CONNECTION_PROVIDER_FAILED'],
    ['event_handler_panic', undefined, 'WHATSAPP_CONNECTION_PROVIDER_FAILED'],
  ])('fatal %s/%s still stops a connected receiver with %s', async (name, code, errorCode) => {
    await connections.connect(owner, binding.accountId, check);
    await receiveConnected();
    event('warning', { code: 'unhandled_message_payload' });
    await settle();
    const spawnCount = jest.mocked(receiver.spawnWhatsAppReceiver).mock.calls.length;
    event(name!, code ? { code } : undefined);
    await settle();
    expect(await connections.state(owner, binding.accountId)).toMatchObject({
      phase: 'failed',
      desiredRunning: false,
      verifiedConnected: false,
      errorCode,
    });
    expect(registry.lock).toBe(false);
    event('warning', { code: 'unhandled_message_payload' });
    event('connected');
    await connections.recover();
    await settle();
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledTimes(spawnCount);
    expect(capture).toHaveBeenCalledTimes(1);
  });
  test.each([
    ['error', 'WHATSAPP_CONNECTION_PROVIDER_EVENT_ERROR'],
    ['logged_out', 'WHATSAPP_CONNECTION_PROVIDER_EVENT_LOGGED_OUT'],
    ['event_handler_panic', 'WHATSAPP_CONNECTION_PROVIDER_EVENT_HANDLER_PANIC'],
  ])('records a safe diagnostic for provider event %s', async (name, diagnosticCode) => {
    await connections.connect(owner, binding.accountId, check);
    await receiveConnected();
    report.mockClear();
    const sensitiveValues = ['provider-private-code', 'provider-private-message', '+60123456789'];
    event(name!, {
      code: sensitiveValues[0],
      message: sensitiveValues[1],
      phone: sensitiveValues[2],
    });
    await settle();
    expect(await connections.state(owner, binding.accountId)).toMatchObject({
      phase: 'failed',
      desiredRunning: false,
      verifiedConnected: false,
      errorCode: 'WHATSAPP_CONNECTION_PROVIDER_FAILED',
    });
    expect(report).toHaveBeenCalledWith(diagnosticCode);
    expect(report).toHaveBeenCalledWith('WHATSAPP_CONNECTION_PROVIDER_FAILED');
    expect(report.mock.calls.flat()).not.toEqual(expect.arrayContaining(sensitiveValues));
  });
  test.each(['stop', 'pairing-logout', 'revoked-authority'])(
    '%s cannot be undone by late warning/connected events or recovery',
    async (action) => {
      const authority = jest.fn(async () => {});
      connections = new WhatsAppConnections(
        {
          pool,
          receiverPool,
          config,
          operatorBindings: () => [],
          authorizeBackground: authority,
          capture,
          reportFailure: report,
        },
        registry,
      );
      await connections.connect(owner, binding.accountId, check);
      if (action !== 'pairing-logout') await receiveConnected();
      event('warning', { code: 'unhandled_message_payload' });
      await settle();
      const spawnCount = jest.mocked(receiver.spawnWhatsAppReceiver).mock.calls.length;
      const captureCount = capture.mock.calls.length;
      report.mockClear();
      if (action === 'stop') await connections.disconnect(owner, binding.accountId, check);
      else if (action === 'pairing-logout') await connections.cancelPairing(owner);
      else {
        authority.mockRejectedValue(new FoundationError('WHATSAPP_CONNECTION_AUTHORITY_REVOKED'));
        event('warning', { code: 'unhandled_message_payload' });
        await settle();
      }
      event('warning', { code: 'unhandled_message_payload' });
      event('connected');
      await connections.recover();
      await settle();
      expect(await connections.state(owner, binding.accountId)).toMatchObject({
        phase: action === 'stop' ? 'stopped' : 'failed',
        desiredRunning: false,
        verifiedConnected: false,
        ...(action === 'revoked-authority'
          ? { errorCode: 'WHATSAPP_CONNECTION_AUTHORITY_REVOKED' }
          : {}),
      });
      expect(report).not.toHaveBeenCalledWith(
        'WHATSAPP_CONNECTION_PROVIDER_WARNING_UNHANDLED_MESSAGE_PAYLOAD',
      );
      expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledTimes(spawnCount);
      expect(capture).toHaveBeenCalledTimes(captureCount);
    },
  );
  test('provider warnings expose no untrusted free-text payload in the error code', async () => {
    await connections.connect(owner, binding.accountId, check);
    event('warning', { code: 'synthetic-private-data\nqr=secret' });
    await settle();
    expect(await connections.state(owner, binding.accountId)).toMatchObject({
      phase: 'failed',
      verifiedConnected: false,
      errorCode: 'WHATSAPP_CONNECTION_PROVIDER_WARNING_UNSPECIFIED',
    });
    expect(JSON.stringify(report.mock.calls)).not.toContain('synthetic-private-data');
    expect(capture).not.toHaveBeenCalled();
  });
  test('session expiry after pairing and AI Off do not stop background receiving', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    await connections.connect(owner, binding.accountId, check);
    await receiveConnected();
    revoked = true;
    jest.advanceTimersByTime(5000);
    await settle();
    expect(report.mock.calls).toEqual([]);
    expect(await connections.state(owner, binding.accountId)).toMatchObject({
      verifiedConnected: true,
      desiredRunning: true,
    });
    expect(receiver.stopWhatsAppReceiver).toHaveBeenCalledTimes(1);
    expect(capture.mock.calls.length).toBeGreaterThan(1);
    await connections.cancelPairing(owner);
    expect(receiver.stopWhatsAppReceiver).toHaveBeenCalledTimes(1);
  });
  test('pairing expires without scan instead of fabricating connected', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    await connections.connect(owner, binding.accountId, check);
    await jest.advanceTimersByTimeAsync(300000);
    await settle();
    expect(await connections.state(owner, binding.accountId)).toMatchObject({
      phase: 'expired',
      desiredRunning: false,
      verifiedConnected: false,
    });
    expect(receiver.stopWhatsAppReceiver).toHaveBeenCalledTimes(1);
  });
  test('confirmed pairing cannot expire while authentication promotion is pending', async () => {
    const gate = barrier();
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    await connections.connect(owner, binding.accountId, check);
    await jest.advanceTimersByTimeAsync(299999);
    const persistAuthentication = registry.authenticated.bind(registry);
    jest.spyOn(registry, 'authenticated').mockImplementationOnce(async (accountBinding) => {
      await gate.wait;
      return persistAuthentication(accountBinding);
    });

    event('connected');
    await waitFor(() => jest.mocked(registry.authenticated).mock.calls.length === 1);
    await jest.advanceTimersByTimeAsync(2);
    await settle();

    expect(registry.rows.get(binding.accountId)!.state.desiredRunning).toBe(true);
    expect(registry.rows.get(binding.accountId)!.state.phase).toBe('pairing');
    expect(registry.finishCount).toBe(0);
    expect(receiver.stopWhatsAppReceiver).toHaveBeenCalledTimes(1);

    gate.release();
    await waitFor(() => jest.mocked(receiver.spawnWhatsAppReceiver).mock.calls.length === 2);
    expect(registry.rows.get(binding.accountId)!.authenticated).toBe(true);
    expect(registry.rows.get(binding.accountId)!.state.desiredRunning).toBe(true);
  });
  test('explicit Stop clears startup preference; shutdown preserves it and recovery uses sync, not QR auth', async () => {
    await connections.connect(owner, binding.accountId, check);
    await receiveConnected();
    await connections.shutdown();
    expect((await connections.state(owner, binding.accountId)).desiredRunning).toBe(true);
    const recovered = new WhatsAppConnections(
      {
        pool,
        receiverPool,
        config,
        operatorBindings: () => [],
        authorizeBackground: async () => {},
        capture,
        reportFailure: report,
      },
      registry,
    );
    await recovered.recover();
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenLastCalledWith(
      config,
      binding.storePath,
      false,
    );
    await recovered.disconnect(owner, binding.accountId, check);
    expect((await recovered.state(owner, binding.accountId)).desiredRunning).toBe(false);
    await recovered.shutdown();
  });
  test('revoked pairing event and provider failures stop rather than return fake success', async () => {
    await connections.connect(owner, binding.accountId, check);
    revoked = true;
    event('connected');
    await settle();
    expect(await connections.state(owner, binding.accountId)).toMatchObject({
      phase: 'failed',
      verifiedConnected: false,
    });
    expect(capture).not.toHaveBeenCalled();
  });
  test('temporary capture-lock contention preserves receiving and retries on the existing timer', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    capture.mockRejectedValueOnce(new FoundationError('WHATSAPP_SYNC_RUNNING'));
    await connections.connect(owner, binding.accountId, check);
    await receiveConnected();
    const stopCount = jest.mocked(receiver.stopWhatsAppReceiver).mock.calls.length;
    const spawnCount = jest.mocked(receiver.spawnWhatsAppReceiver).mock.calls.length;
    expect(await connections.state(owner, binding.accountId)).toMatchObject({
      phase: 'connected',
      desiredRunning: true,
      verifiedConnected: true,
    });
    expect(report).toHaveBeenCalledWith('WHATSAPP_SYNC_RUNNING');
    expect(registry.lock).toBe(true);
    expect(capture).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(3000);
    await settle();
    expect(capture).toHaveBeenCalledTimes(2);
    expect(await connections.state(owner, binding.accountId)).toMatchObject({
      phase: 'connected',
      desiredRunning: true,
      verifiedConnected: true,
    });
    expect(receiver.stopWhatsAppReceiver).toHaveBeenCalledTimes(stopCount);
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledTimes(spawnCount);
  });

  test('attachment handoff releases the local lease, preserves desire and recovers without enable', async () => {
    await connections.connect(owner, binding.accountId, check);
    await receiveConnected();
    const enable = jest.spyOn(registry, 'enable');
    const spawnCount = jest.mocked(receiver.spawnWhatsAppReceiver).mock.calls.length;
    const run = jest.fn(async () => {
      expect(registry.lock).toBe(false);
      expect(await connections.state(owner, binding.accountId)).toMatchObject({
        desiredRunning: true,
        phase: 'stopped',
        verifiedConnected: false,
      });
      return 'synthetic verified attachment result';
    });
    await expect(connections.withMediaDownload(binding, check, run)).resolves.toBe(
      'synthetic verified attachment result',
    );
    expect(run).toHaveBeenCalledTimes(1);
    expect(enable).not.toHaveBeenCalled();
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledTimes(spawnCount + 1);
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenLastCalledWith(
      config,
      binding.storePath,
      false,
    );
    expect(await connections.state(owner, binding.accountId)).toMatchObject({
      desiredRunning: true,
      verifiedConnected: false,
    });
    event('connected');
    await settle();
    expect((await connections.state(owner, binding.accountId)).verifiedConnected).toBe(true);
  });

  test('request-scoped media authorization can resolve a company admin read binding', async () => {
    const resolveBinding = jest.fn(async () => {
      throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
    });
    const scopedConnections = new WhatsAppConnections(
      {
        pool,
        receiverPool,
        config,
        operatorBindings: () => [],
        resolveBinding,
        authorizeBackground: async () => undefined,
        capture,
        reportFailure: report,
      },
      registry,
    );
    jest.spyOn(pool, 'connect').mockImplementation(async () => registry.client);
    const companyBinding = { ...binding, companyLine: true as const };
    const authorize = jest.fn(async (_client: PoolClient) => undefined);
    const resolveAuthorizedBinding = jest.fn(async (client: PoolClient) => {
      await authorize(client);
      return companyBinding;
    });
    const run = jest.fn(async () => 'verified media result');

    await expect(
      scopedConnections.withMediaDownload(companyBinding, authorize, run, resolveAuthorizedBinding),
    ).resolves.toBe('verified media result');

    expect(resolveAuthorizedBinding).toHaveBeenCalledWith(registry.client);
    expect(authorize).toHaveBeenCalledTimes(1);
    expect(resolveBinding).not.toHaveBeenCalled();
    expect(run).toHaveBeenCalledTimes(1);
    expect(registry.client.release).toHaveBeenCalledTimes(1);
  });

  test.each(['tenant', 'user', 'account', 'store'] as const)(
    'request-scoped binding validation fails closed for a %s mismatch',
    async (mismatch) => {
      jest.spyOn(pool, 'connect').mockImplementation(async () => registry.client);
      const authorize = jest.fn(async (_client: PoolClient) => undefined);
      const changed = { ...binding };
      if (mismatch === 'tenant') changed.tenantId = 'other-tenant';
      if (mismatch === 'user') changed.riverUserId = 'other-user';
      if (mismatch === 'account') changed.accountId = randomUUID();
      if (mismatch === 'store') changed.storePath = join(directory, 'other-store');
      const resolveAuthorizedBinding = jest.fn(async () => changed);
      const run = jest.fn(async () => undefined);

      await expect(
        connections.withMediaDownload(binding, authorize, run, resolveAuthorizedBinding),
      ).rejects.toMatchObject({
        code: mismatch === 'store' ? 'WHATSAPP_BINDING_CONFLICT' : 'WHATSAPP_ACCOUNT_NOT_FOUND',
      });

      expect(authorize).not.toHaveBeenCalled();
      expect(run).not.toHaveBeenCalled();
      expect(registry.client.release).toHaveBeenCalledTimes(1);
    },
  );

  test.each(['SESSION_INVALID', 'WHATSAPP_MESSAGE_NOT_FOUND'] as const)(
    'request-scoped %s prevents provider work',
    async (code) => {
      jest.spyOn(pool, 'connect').mockImplementation(async () => registry.client);
      const authorize = jest.fn(async (_client: PoolClient) => undefined);
      const resolveAuthorizedBinding = jest.fn(async () => {
        throw new FoundationError(code);
      });
      const run = jest.fn(async () => undefined);

      await expect(
        connections.withMediaDownload(binding, authorize, run, resolveAuthorizedBinding),
      ).rejects.toMatchObject({ code });

      expect(authorize).not.toHaveBeenCalled();
      expect(run).not.toHaveBeenCalled();
      expect(registry.client.release).toHaveBeenCalledTimes(1);
    },
  );

  test('a failed download recovers the receiver and still returns its original failure', async () => {
    await connections.connect(owner, binding.accountId, check);
    await receiveConnected();
    const spawnCount = jest.mocked(receiver.spawnWhatsAppReceiver).mock.calls.length;
    await expect(
      connections.withMediaDownload(binding, check, async () => {
        throw new FoundationError('WHATSAPP_MEDIA_PROVIDER_FAILED');
      }),
    ).rejects.toMatchObject({ code: 'WHATSAPP_MEDIA_PROVIDER_FAILED' });
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledTimes(spawnCount + 1);
    expect((await connections.state(owner, binding.accountId)).desiredRunning).toBe(true);
  });

  test('periodic recovery does not restart a receiver during an active media download', async () => {
    await connections.connect(owner, binding.accountId, check);
    await receiveConnected();
    const spawnCount = jest.mocked(receiver.spawnWhatsAppReceiver).mock.calls.length;
    const gate = barrier();
    let downloadEntered = false;
    const download = connections.withMediaDownload(binding, check, async () => {
      downloadEntered = true;
      await gate.wait;
    });
    try {
      await waitFor(() => downloadEntered);
      await connections.recover();
      expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledTimes(spawnCount);
      expect(report).not.toHaveBeenCalledWith('WHATSAPP_CONNECTION_RUNNING');
      gate.release();
      await download;
      expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledTimes(spawnCount + 1);
    } finally {
      gate.release();
    }
  });

  test.each(['tenant', 'user', 'store'] as const)(
    '%s mismatch cannot pause a verified local receiver',
    async (mismatch) => {
      await connections.connect(owner, binding.accountId, check);
      await receiveConnected();
      const stopCount = jest.mocked(receiver.stopWhatsAppReceiver).mock.calls.length;
      const changed = { ...binding };
      if (mismatch === 'tenant') changed.tenantId = 'other-tenant';
      if (mismatch === 'user') changed.riverUserId = 'other-user';
      if (mismatch === 'store') changed.storePath = join(directory, 'other-store');
      const run = jest.fn(async () => undefined);
      await expect(connections.withMediaDownload(changed, check, run)).rejects.toMatchObject({
        code: mismatch === 'store' ? 'WHATSAPP_BINDING_CONFLICT' : 'WHATSAPP_ACCOUNT_NOT_FOUND',
      });
      expect(run).not.toHaveBeenCalled();
      expect(receiver.stopWhatsAppReceiver).toHaveBeenCalledTimes(stopCount);
      expect(registry.lock).toBe(true);
    },
  );

  test('a durable foreign-worker connection without a local job is never paused', async () => {
    jest.spyOn(pool, 'connect').mockImplementation(async () => registry.client);
    const row = registry.rows.get(binding.accountId)!;
    row.authenticated = true;
    row.state = {
      accountId: binding.accountId,
      desiredRunning: true,
      verifiedConnected: true,
      phase: 'connected',
    };
    registry.lock = true;
    const run = jest.fn(async () => undefined);
    await expect(connections.withMediaDownload(binding, check, run)).rejects.toMatchObject({
      code: 'WHATSAPP_MEDIA_RECEIVER_RUNNING',
    });
    expect(run).not.toHaveBeenCalled();
    expect(receiver.stopWhatsAppReceiver).not.toHaveBeenCalled();
    expect(registry.finishCount).toBe(0);
    expect(registry.lock).toBe(true);
  });

  test('pairing is not eligible for attachment handoff', async () => {
    await connections.connect(owner, binding.accountId, check);
    const run = jest.fn(async () => undefined);
    await expect(connections.withMediaDownload(binding, check, run)).rejects.toMatchObject({
      code: 'WHATSAPP_MEDIA_RECEIVER_RUNNING',
    });
    expect(run).not.toHaveBeenCalled();
    expect(receiver.stopWhatsAppReceiver).not.toHaveBeenCalled();
  });

  test('revoked request is checked before any receiver stop', async () => {
    await connections.connect(owner, binding.accountId, check);
    await receiveConnected();
    const stopCount = jest.mocked(receiver.stopWhatsAppReceiver).mock.calls.length;
    revoked = true;
    const run = jest.fn(async () => undefined);
    await expect(connections.withMediaDownload(binding, check, run)).rejects.toMatchObject({
      code: 'SESSION_INVALID',
    });
    expect(run).not.toHaveBeenCalled();
    expect(receiver.stopWhatsAppReceiver).toHaveBeenCalledTimes(stopCount);
    expect(registry.lock).toBe(true);
  });

  test.each(['request', 'background'] as const)(
    '%s revocation keeps attachment authorization separate from durable reception',
    async (authority) => {
      await connections.connect(owner, binding.accountId, check);
      await receiveConnected();
      const spawnCount = jest.mocked(receiver.spawnWhatsAppReceiver).mock.calls.length;
      await expect(
        connections.withMediaDownload(binding, check, async () => {
          if (authority === 'request') {
            revoked = true;
            await check(registry.client);
          } else backgroundRevoked = true;
          return 'synthetic result must not reach caller';
        }),
      ).rejects.toMatchObject({
        code: authority === 'request' ? 'SESSION_INVALID' : 'WHATSAPP_OWNER_UNAVAILABLE',
      });
      expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledTimes(
        spawnCount + (authority === 'request' ? 1 : 0),
      );
      expect(registry.lock).toBe(authority === 'request');
    },
  );

  test('a paused receiver keeps its capacity slot and resumes without double counting', async () => {
    config.maxReceivers = 1;
    const id = randomUUID();
    const second = { ...binding, accountId: id, storePath: join(directory, id) };
    registry.rows.set(id, {
      binding: second,
      registered: true,
      authenticated: false,
      state: { accountId: id, phase: 'idle', desiredRunning: false, verifiedConnected: false },
    });
    await connections.connect(owner, binding.accountId, check);
    await receiveConnected();
    const spawnCount = jest.mocked(receiver.spawnWhatsAppReceiver).mock.calls.length;
    await connections.withMediaDownload(binding, check, async () => {
      expect(registry.lock).toBe(false);
      await expect(connections.connect(owner, id, check)).rejects.toMatchObject({
        code: 'WHATSAPP_CONNECTION_CAPACITY',
      });
    });
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledTimes(spawnCount + 1);
    expect((await connections.state(owner, binding.accountId)).desiredRunning).toBe(true);
  });

  test('uncached downloads on a stopped account are gated without starting a receiver', async () => {
    // Synthetic pool boundary; this lifecycle suite deliberately has no live PG.
    jest.spyOn(pool, 'connect').mockImplementation(async () => registry.client);
    const gate = barrier();
    let entered = false;
    const download = connections.withMediaDownload(binding, check, async () => {
      entered = true;
      await gate.wait;
      return 'synthetic attachment result';
    });
    try {
      await waitFor(() => entered);
      const second = jest.fn(async () => undefined);
      await expect(connections.withMediaDownload(binding, check, second)).rejects.toMatchObject({
        code: 'WHATSAPP_MEDIA_RECEIVER_RUNNING',
      });
      expect(second).not.toHaveBeenCalled();
      await expect(connections.connect(owner, binding.accountId, check)).rejects.toMatchObject({
        code: 'WHATSAPP_CONNECTION_RUNNING',
      });
    } finally {
      gate.release();
    }
    await expect(download).resolves.toBe('synthetic attachment result');
    expect(receiver.spawnWhatsAppReceiver).not.toHaveBeenCalled();
    expect((await connections.state(owner, binding.accountId)).desiredRunning).toBe(false);
  });

  test('forward reserves the stopped receiver store and retires its dispatch readiness after resume', async () => {
    await connections.connect(owner, binding.accountId, check);
    await receiveConnected();
    // Synthetic PG boundary here; cross-worker lock acceptance belongs to isolated PG QC.
    jest.spyOn(pool, 'connect').mockImplementation(async () => registry.client);
    const query = jest.spyOn(registry.client, 'query').mockImplementation(async () => ({
      command: 'SELECT',
      rowCount: 1,
      oid: 0,
      fields: [],
      rows: [{ locked: true, unlocked: true }],
    }));
    const count = jest.mocked(receiver.spawnWhatsAppReceiver).mock.calls.length;
    let retiredReadiness: (() => Promise<void>) | undefined;
    const value = await connections.withForward(binding, check, async (assertForwardReady) => {
      retiredReadiness = assertForwardReady;
      expect(registry.lock).toBe(false);
      expect((await connections.state(owner, binding.accountId)).phase).toBe('stopped');
      await expect(connections.assertReady(binding)).rejects.toMatchObject({
        code: 'WHATSAPP_CONNECTION_NOT_READY',
      });
      await assertForwardReady();
      return 'synthetic accepted forward';
    });
    expect(value).toBe('synthetic accepted forward');
    expect(query.mock.calls.some(([sql]) => String(sql).includes('pg_try_advisory_lock'))).toBe(
      true,
    );
    expect(query.mock.calls.some(([sql]) => String(sql).includes('pg_advisory_unlock'))).toBe(true);
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledTimes(count + 1);
    expect((await connections.state(owner, binding.accountId)).desiredRunning).toBe(true);
    if (!retiredReadiness) throw new Error('QC_FORWARD_READINESS_NOT_CAPTURED');
    await expect(retiredReadiness()).rejects.toMatchObject({ code: 'WHATSAPP_CONNECTION_STOPPED' });
  });

  test('forward rechecks revoked login without disabling separately consented reception', async () => {
    await connections.connect(owner, binding.accountId, check);
    await receiveConnected();
    jest.spyOn(pool, 'connect').mockImplementation(async () => registry.client);
    jest.spyOn(registry.client, 'query').mockImplementation(async () => ({
      command: 'SELECT',
      rowCount: 1,
      oid: 0,
      fields: [],
      rows: [{ locked: true, unlocked: true }],
    }));
    const dispatch = jest.fn();
    const count = jest.mocked(receiver.spawnWhatsAppReceiver).mock.calls.length;
    await expect(
      connections.withForward(binding, check, async (assertForwardReady) => {
        revoked = true;
        await assertForwardReady();
        dispatch();
      }),
    ).rejects.toMatchObject({ code: 'SESSION_INVALID' });
    expect(dispatch).not.toHaveBeenCalled();
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledTimes(count + 1);
    expect((await connections.state(owner, binding.accountId)).desiredRunning).toBe(true);
  });

  test('per-account handoff blocks duplicate downloads and Start; Stop drains it without resuming', async () => {
    await connections.connect(owner, binding.accountId, check);
    await receiveConnected();
    const spawnCount = jest.mocked(receiver.spawnWhatsAppReceiver).mock.calls.length;
    const gate = barrier();
    let entered = false;
    const download = connections.withMediaDownload(binding, check, async () => {
      entered = true;
      await gate.wait;
      return 'synthetic verified attachment';
    });
    try {
      await waitFor(() => entered);
      await expect(
        connections.withMediaDownload(binding, check, async () => undefined),
      ).rejects.toMatchObject({ code: 'WHATSAPP_MEDIA_RECEIVER_RUNNING' });
      await expect(connections.connect(owner, binding.accountId, check)).rejects.toMatchObject({
        code: 'WHATSAPP_CONNECTION_RUNNING',
      });
      let stopped = false;
      const stop = connections.disconnect(owner, binding.accountId, check).then((state) => {
        stopped = true;
        return state;
      });
      await waitFor(() => !registry.rows.get(binding.accountId)!.state.desiredRunning);
      expect(stopped).toBe(false);
      gate.release();
      await expect(download).resolves.toBe('synthetic verified attachment');
      expect((await stop).desiredRunning).toBe(false);
      expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledTimes(spawnCount);
    } finally {
      gate.release();
    }
  });

  test('durable Stop by another worker is honored even without the local cancellation flag', async () => {
    await connections.connect(owner, binding.accountId, check);
    await receiveConnected();
    const spawnCount = jest.mocked(receiver.spawnWhatsAppReceiver).mock.calls.length;
    await connections.withMediaDownload(binding, check, async () => {
      await registry.disable(binding, check);
    });
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledTimes(spawnCount);
    expect((await connections.state(owner, binding.accountId)).desiredRunning).toBe(false);
  });

  test('shutdown waits for in-flight attachment operation and never resumes it', async () => {
    await connections.connect(owner, binding.accountId, check);
    await receiveConnected();
    const spawnCount = jest.mocked(receiver.spawnWhatsAppReceiver).mock.calls.length;
    const gate = barrier();
    let entered = false;
    const download = connections.withMediaDownload(binding, check, async () => {
      entered = true;
      await gate.wait;
    });
    try {
      await waitFor(() => entered);
      let closed = false;
      const shutdown = connections.shutdown().then(() => {
        closed = true;
      });
      await settle();
      expect(closed).toBe(false);
      gate.release();
      await download;
      await shutdown;
      expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledTimes(spawnCount);
      await expect(
        connections.withMediaDownload(binding, check, async () => undefined),
      ).rejects.toMatchObject({ code: 'WHATSAPP_CONNECTION_STOPPED' });
    } finally {
      gate.release();
    }
  });

  test('shutdown stops active receivers even when an in-flight recovery pass rejects', async () => {
    await connections.connect(owner, binding.accountId, check);
    await receiveConnected();
    const gate = barrier();
    let recoveryEntered = false;
    jest.spyOn(registry, 'recoverable').mockImplementation(async () => {
      recoveryEntered = true;
      await gate.wait;
      throw new Error('synthetic recovery failure');
    });
    const recovery = connections.recover();
    const recoveryOutcome = recovery.then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    try {
      await waitFor(() => recoveryEntered);
      const shutdown = connections.shutdown();
      gate.release();
      await expect(shutdown).rejects.toMatchObject({
        code: 'WHATSAPP_CONNECTION_SHUTDOWN_RECOVERY_FAILED',
      });
      await expect(recoveryOutcome).resolves.toMatchObject({ ok: false });
      expect(registry.rows.get(binding.accountId)!.state.phase).toBe('stopped');
      expect(registry.lock).toBe(false);
      expect(receiver.stopWhatsAppReceiver).toHaveBeenCalled();
    } finally {
      gate.release();
    }
  });

  test.each(['stop', 'shutdown'] as const)(
    '%s while recovery heartbeat is pending cannot spawn a receiver',
    async (action) => {
      await connections.connect(owner, binding.accountId, check);
      await receiveConnected();
      const spawnCount = jest.mocked(receiver.spawnWhatsAppReceiver).mock.calls.length;
      const gate = barrier();
      let resuming = false;
      let heartbeatEntered = false;
      jest.spyOn(registry, 'heartbeat').mockImplementation(async () => {
        if (resuming) {
          heartbeatEntered = true;
          await gate.wait;
        }
        return true;
      });
      const download = connections.withMediaDownload(binding, check, async () => {
        resuming = true;
      });
      const outcome = download.then(
        () => ({ ok: true as const }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      try {
        await waitFor(() => heartbeatEntered);
        const stopping =
          action === 'stop'
            ? connections.disconnect(owner, binding.accountId, check)
            : connections.shutdown();
        if (action === 'stop')
          await waitFor(() => !registry.rows.get(binding.accountId)!.state.desiredRunning);
        gate.release();
        expect(await outcome).toMatchObject({
          ok: false,
          error: { code: 'WHATSAPP_CONNECTION_STOPPED' },
        });
        await stopping;
        expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledTimes(spawnCount);
        expect(registry.rows.get(binding.accountId)!.state.desiredRunning).toBe(
          action === 'shutdown',
        );
      } finally {
        gate.release();
      }
    },
  );

  test.each(['stop', 'shutdown'] as const)(
    '%s during capture drain prevents the media operation',
    async (action) => {
      const gate = barrier();
      capture.mockImplementationOnce(async (_binding, authorize) => {
        await gate.wait;
        await authorize(registry.client);
      });
      await connections.connect(owner, binding.accountId, check);
      await receiveConnected();
      const spawnCount = jest.mocked(receiver.spawnWhatsAppReceiver).mock.calls.length;
      const run = jest.fn(async () => ({ downloaded: true }));
      const outcome = connections.withMediaDownload(binding, check, run).then(
        () => ({ ok: true as const }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      try {
        await waitFor(() => jest.mocked(receiver.stopWhatsAppReceiver).mock.calls.length === 2);
        const stopping =
          action === 'stop'
            ? connections.disconnect(owner, binding.accountId, check)
            : connections.shutdown();
        if (action === 'stop')
          await waitFor(() => !registry.rows.get(binding.accountId)!.state.desiredRunning);
        await settle();
        gate.release();
        expect(await outcome).toMatchObject({
          ok: false,
          error: { code: 'WHATSAPP_CONNECTION_STOPPED' },
        });
        expect(run).not.toHaveBeenCalled();
        await stopping;
        expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledTimes(spawnCount);
      } finally {
        gate.release();
      }
    },
  );

  test.each([
    ['WHATSAPP_CONNECTION_STOPPED', true],
    ['WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED', true],
    ['WHATSAPP_OWNER_UNAVAILABLE', false],
    ['WHATSAPP_COMPANY_RECEIVING_DISABLED', false],
    ['WHATSAPP_UNRECOGNIZED_CAPTURE_POLICY', false],
  ] as const)(
    'in-flight capture drain handles %s without weakening authorization or receiver recovery',
    async (code, shouldResume) => {
      const gate = barrier();
      capture.mockImplementationOnce(async (_binding, authorize) => {
        await gate.wait;
        if (code === 'WHATSAPP_CONNECTION_STOPPED') await authorize(registry.client);
        else throw new FoundationError(code);
      });
      await connections.connect(owner, binding.accountId, check);
      await receiveConnected();
      const spawnCount = jest.mocked(receiver.spawnWhatsAppReceiver).mock.calls.length;
      const media = { downloaded: true };
      const run = jest.fn(async () => media);
      const download = connections.withMediaDownload(binding, check, run);
      const outcome = download.then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      try {
        await waitFor(() => jest.mocked(receiver.stopWhatsAppReceiver).mock.calls.length === 2);
        expect(run).not.toHaveBeenCalled();
        gate.release();
        if (code === 'WHATSAPP_CONNECTION_STOPPED') {
          expect(await outcome).toEqual({ ok: true, value: media });
          expect(run).toHaveBeenCalledTimes(1);
        } else {
          expect(await outcome).toMatchObject({ ok: false, error: { code } });
          expect(run).not.toHaveBeenCalled();
        }
        expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledTimes(
          spawnCount + (shouldResume ? 1 : 0),
        );
        expect(registry.rows.get(binding.accountId)!.state.desiredRunning).toBe(shouldResume);
      } finally {
        gate.release();
      }
    },
  );

  test('failed receiver stop prevents download/recovery and remains a shutdown failure', async () => {
    await connections.connect(owner, binding.accountId, check);
    await receiveConnected();
    const spawnCount = jest.mocked(receiver.spawnWhatsAppReceiver).mock.calls.length;
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    jest
      .mocked(receiver.stopWhatsAppReceiver)
      .mockRejectedValueOnce(new FoundationError('WHATSAPP_CONNECTION_STOP_FAILED'));
    const run = jest.fn(async () => undefined);
    await expect(connections.withMediaDownload(binding, check, run)).rejects.toMatchObject({
      code: 'WHATSAPP_CONNECTION_STOP_FAILED',
    });
    expect(run).not.toHaveBeenCalled();
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledTimes(spawnCount);
    expectShutdownFailure = true;
    jest.clearAllTimers();
  });
  test.each([
    [
      'unsupported source schema',
      new FoundationError('WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED'),
      'WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED',
    ],
    [
      'temporary archive database failure',
      new Error('temporary archive database failure'),
      'WHATSAPP_CONNECTION_FAILED',
    ],
  ] as const)(
    'capture failure (%s) is reported while the WhatsApp receiver stays connected and retries',
    async (_name, error, code) => {
      jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
      capture.mockRejectedValueOnce(error).mockRejectedValueOnce(error);
      await connections.connect(owner, binding.accountId, check);
      await receiveConnected();
      expect(await connections.state(owner, binding.accountId)).toMatchObject({
        phase: 'connected',
        desiredRunning: true,
        verifiedConnected: true,
      });
      expect(report).toHaveBeenCalledWith(code);
      expect(registry.lock).toBe(true);
      const spawnCount = jest.mocked(receiver.spawnWhatsAppReceiver).mock.calls.length;
      const stopCount = jest.mocked(receiver.stopWhatsAppReceiver).mock.calls.length;
      jest.advanceTimersByTime(3000);
      await settle();
      expect(capture).toHaveBeenCalledTimes(2);
      expect(report.mock.calls.filter(([reported]) => reported === code)).toHaveLength(1);
      jest.advanceTimersByTime(3000);
      await settle();
      expect(capture).toHaveBeenCalledTimes(3);
      expect(await connections.state(owner, binding.accountId)).toMatchObject({
        phase: 'connected',
        desiredRunning: true,
        verifiedConnected: true,
      });
      expect(report.mock.calls.filter(([reported]) => reported === code)).toHaveLength(1);
      expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledTimes(spawnCount);
      expect(receiver.stopWhatsAppReceiver).toHaveBeenCalledTimes(stopCount);
      jest.useRealTimers();
    },
  );
  test.each(['WHATSAPP_COMPANY_RECEIVING_DISABLED', 'WHATSAPP_UNRECOGNIZED_CAPTURE_POLICY'])(
    'background policy failure %s stops the receiver and clears consent',
    async (code) => {
      capture.mockRejectedValueOnce(new FoundationError(code));
      await connections.connect(owner, binding.accountId, check);
      await receiveConnected();
      await waitFor(() => !registry.rows.get(binding.accountId)!.state.desiredRunning);
      expect(await connections.state(owner, binding.accountId)).toMatchObject({
        phase: 'failed',
        desiredRunning: false,
        verifiedConnected: false,
        errorCode: code,
      });
      expect(registry.lock).toBe(false);
    },
  );
  test('capture authorization observes a durable remote Stop and stops this receiver immediately', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    await connections.connect(owner, binding.accountId, check);
    await receiveConnected();
    capture.mockImplementationOnce(async (_binding, authorize) => {
      await authorize(registry.client);
    });
    registry.rows.get(binding.accountId)!.state.desiredRunning = false;
    jest.advanceTimersByTime(3000);
    await waitFor(() => registry.rows.get(binding.accountId)!.state.phase === 'stopped');
    expect(registry.rows.get(binding.accountId)!.state).toMatchObject({
      phase: 'stopped',
      desiredRunning: false,
      verifiedConnected: false,
    });
    expect(registry.lock).toBe(false);
    jest.useRealTimers();
  });
  test.each([
    [
      'PostgreSQL connection failure',
      Object.assign(new Error('private database failure'), { code: '08006' }),
    ],
    ['PostgreSQL pool checkout timeout', new Error('timeout exceeded when trying to connect')],
  ])('transient %s in periodic authorization recovers with consent', async (_name, failure) => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    await connections.connect(owner, binding.accountId, check);
    await receiveConnected();
    authorizeBackground.mockRejectedValueOnce(failure);
    capture.mockImplementation(async () => undefined);
    jest.advanceTimersByTime(5000);
    await waitFor(() => registry.rows.get(binding.accountId)!.state.phase === 'stopped');
    expect(registry.rows.get(binding.accountId)!.state).toMatchObject({
      phase: 'stopped',
      desiredRunning: true,
      verifiedConnected: false,
      errorCode: 'WHATSAPP_CONNECTION_DEPENDENCY_UNAVAILABLE',
    });
    expect(registry.lock).toBe(false);

    const spawnCount = jest.mocked(receiver.spawnWhatsAppReceiver).mock.calls.length;
    await jest.advanceTimersByTimeAsync(10_000);
    await connections.recover();
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledTimes(spawnCount + 1);
    event('connected');
    await waitFor(() => registry.rows.get(binding.accountId)!.state.phase === 'connected');
    expect(registry.rows.get(binding.accountId)!.state).toMatchObject({
      desiredRunning: true,
      verifiedConnected: true,
    });
    await connections.disconnect(owner, binding.accountId, check);
    jest.useRealTimers();
  });
  test('revoked receiver authorization stops permanently and is not recovered', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    await connections.connect(owner, binding.accountId, check);
    await receiveConnected();
    const spawnCount = jest.mocked(receiver.spawnWhatsAppReceiver).mock.calls.length;
    backgroundRevoked = true;
    jest.advanceTimersByTime(3000);
    await waitFor(() => registry.rows.get(binding.accountId)!.state.phase === 'failed');
    expect(registry.rows.get(binding.accountId)!.state).toMatchObject({
      phase: 'failed',
      desiredRunning: false,
      verifiedConnected: false,
      errorCode: 'WHATSAPP_OWNER_UNAVAILABLE',
    });
    await connections.recover();
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledTimes(spawnCount);
    expect(registry.lock).toBe(false);
    jest.useRealTimers();
  });
  test('HTTP requires authentication/consent/origin; wrong owner cannot poll QR or Stop', async () => {
    const route = `/whatsapp/accounts/${binding.accountId}`;
    await request(app)
      .get(route + '/connection')
      .expect(401);
    await request(app)
      .post(route + '/connect')
      .set('x-test-user', owner.riverUserId)
      .set('origin', 'http://evil')
      .send({ consent: true })
      .expect(403);
    await request(app)
      .post(route + '/connect')
      .set('x-test-user', owner.riverUserId)
      .set('origin', origin)
      .send({})
      .expect(400);
    await request(app)
      .get(route + '/connection')
      .set('x-test-user', 'other')
      .expect(404);
    await request(app)
      .post(route + '/disconnect')
      .set('x-test-user', 'other')
      .set('origin', origin)
      .send({})
      .expect(404);
    const result = await request(app)
      .get(route + '/connection')
      .set('x-test-user', owner.riverUserId)
      .expect(200);
    expect(result.headers['cache-control']).toBe('no-store');
    expect(JSON.stringify(result.body)).not.toContain(directory);
    expect(receiver.spawnWhatsAppReceiver).not.toHaveBeenCalled();
  });
  test('HTTP maps invalid user-supplied connection input to 400', async () => {
    const create = jest.spyOn(connections, 'create');
    const result = await request(app)
      .post('/whatsapp/connections')
      .set('x-test-user', owner.riverUserId)
      .set('origin', origin)
      .send({ label: '', timeZone: 'Asia/Singapore' })
      .expect(400);

    expect(result.body).toMatchObject({
      success: false,
      error_code: 'WHATSAPP_CONNECTION_INPUT_INVALID',
      write_allowed: false,
    });
    expect(create).not.toHaveBeenCalled();
  });
  test('company-line mode blocks self-registration of personal WhatsApp accounts', async () => {
    allowPersonalAccountCreation = false;
    const create = jest.spyOn(connections, 'create');
    const result = await request(app)
      .post('/whatsapp/connections')
      .set('x-test-user', owner.riverUserId)
      .set('origin', origin)
      .send({ label: 'Work', timeZone: 'Asia/Singapore' })
      .expect(403);

    expect(result.body).toMatchObject({
      success: false,
      error_code: 'WHATSAPP_PERSONAL_ACCOUNT_CREATION_DISABLED',
      write_allowed: false,
    });
    expect(create).not.toHaveBeenCalled();
  });
  test('company QR is hidden after pairing permission is revoked and the in-flight attempt stops', async () => {
    companyAccount = true;
    const route = `/whatsapp/accounts/${binding.accountId}`;
    await request(app)
      .post(route + '/connect')
      .set('x-test-user', owner.riverUserId)
      .set('origin', origin)
      .send({ consent: true })
      .expect(200);
    event('qr_code', { code: 'synthetic-private-company-qr' });
    await settle();
    companyPairingAllowed = false;
    const response = await request(app)
      .get(route + '/connection')
      .set('x-test-user', owner.riverUserId)
      .expect(200);
    expect(response.body.connection).not.toHaveProperty('qrCode');
    expect(response.body.connection).not.toHaveProperty('qrExpiresAt');
    event('connected');
    await settle();
    expect(registry.rows.get(binding.accountId)?.authenticated).toBe(false);
    expect(capture).not.toHaveBeenCalled();
    expect(registry.rows.get(binding.accountId)?.state.phase).toBe('failed');
  });
  test('company pairing permission is required before starting a provider process', async () => {
    companyAccount = true;
    companyPairingAllowed = false;
    const response = await request(app)
      .post(`/whatsapp/accounts/${binding.accountId}/connect`)
      .set('x-test-user', owner.riverUserId)
      .set('origin', origin)
      .send({ consent: true })
      .expect(403);
    expect(response.body.error_code).toBe('WHATSAPP_COMPANY_PAIRING_DENIED');
    expect(receiver.spawnWhatsAppReceiver).not.toHaveBeenCalled();
  });
  test('a rejected phone identity cannot authenticate, start sync or capture messages', async () => {
    verifyConnectedIdentity.mockRejectedValue(
      new FoundationError('WHATSAPP_COMPANY_PHONE_MISMATCH'),
    );
    await connections.connect(owner, binding.accountId, check);
    event('connected');
    await settle();
    expect(verifyConnectedIdentity).toHaveBeenCalledWith(binding, registry.client);
    expect(registry.rows.get(binding.accountId)?.authenticated).toBe(false);
    expect(receiver.spawnWhatsAppReceiver).toHaveBeenCalledTimes(1);
    expect(capture).not.toHaveBeenCalled();
    expect(registry.rows.get(binding.accountId)?.state.phase).toBe('failed');
  });
  test.each(['WHATSAPP_CONNECTION_CONFIG_INVALID', 'WHATSAPP_CONNECTION_STORE_INVALID'])(
    'HTTP keeps server-side %s in the service-failure class',
    async (code) => {
      jest.spyOn(connections, 'state').mockRejectedValue(new FoundationError(code));

      const result = await request(app)
        .get(`/whatsapp/accounts/${binding.accountId}/connection`)
        .set('x-test-user', owner.riverUserId)
        .expect(503);

      expect(result.body).toMatchObject({
        success: false,
        error_code: code,
        write_allowed: false,
      });
      expect(report).toHaveBeenCalledWith(code);
    },
  );
  test('invalid create rejects before accessing the database', async () => {
    const isolated = new WhatsAppConnectionRegistry(pool, directory, receiverPool);
    await expect(
      isolated.create(owner, { label: '', timeZone: 'Asia/Singapore' }, check),
    ).rejects.toThrow('INPUT_INVALID');
    await expect(
      connections.create(
        owner,
        JSON.parse('{"label":"personal","timeZone":"Asia/Singapore","storePath":"forged"}'),
        check,
      ),
    ).rejects.toThrow('INPUT_INVALID');
  });
  test('overlong new allocation fails before DB borrow, authorization or insert', async () => {
    jest.replaceProperty(process, 'platform', 'win32');
    const connect = jest.spyOn(pool, 'connect');
    const query = jest.spyOn(pool, 'query');
    const authorize = jest.fn(check);
    const isolated = new WhatsAppConnectionRegistry(pool, socketStore(108), receiverPool);
    await expect(
      isolated.create(owner, { label: 'Personal', timeZone: 'Asia/Singapore' }, authorize),
    ).rejects.toThrow(new FoundationError('WHATSAPP_CONNECTION_SOCKET_PATH_TOO_LONG'));
    expect(connect).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
    expect(authorize).not.toHaveBeenCalled();
    expect(receiver.spawnWhatsAppReceiver).not.toHaveBeenCalled();
  });
});

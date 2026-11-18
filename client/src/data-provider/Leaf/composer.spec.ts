import { webcrypto } from 'node:crypto';
import { serialize, deserialize } from 'node:v8';
import { AxiosError, AxiosHeaders } from 'axios';
import { TextEncoder, TextDecoder } from 'node:util';
import type {
  LeafComposerRecord,
  LeafComposerTarget,
  LeafComposerMutation,
  LeafComposerState,
} from '../../../../packages/data-provider/src/leaf-composer';
import type { CachedLeafContext, ComposerRecordStorage } from './cache';
import type { ComposerTransport } from './composer';
import {
  canonicalComposerTarget,
  composerTargetKey,
} from '../../../../packages/data-provider/src/leaf-composer';
import { beginLeafSession, lockActiveLeafSession } from './session';
import { LeafComposerController } from './composer';
import { LeafCache } from './cache';

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
Object.defineProperty(globalThis, 'TextEncoder', { value: TextEncoder });
Object.defineProperty(globalThis, 'TextDecoder', { value: TextDecoder });
Object.defineProperty(globalThis, 'structuredClone', {
  value: (value: unknown) => deserialize(serialize(value)),
  configurable: true,
});

const target: LeafComposerTarget = {
  room: { type: 'single', groupIds: ['1'] },
  slot: { kind: 'new', index: 0 },
};
const state = {
  text: 'Synthetic private candidate',
  files: {
    fileIds: ['paste'],
    pendingPastes: { paste: { text: 'Synthetic private paste', selectionStart: 0 } },
  },
};
const context = (accountId: string): CachedLeafContext => ({
  accountId,
  room: { ...target.room, state: 'READY', updatedAt: new Date().toISOString() },
  cacheMaxAgeMs: 72 * 3600000,
  sessionExpiresAt: new Date(Date.now() + 86400000).toISOString(),
  servedAt: new Date().toISOString(),
  groups: [
    {
      groupId: '1',
      name: 'Synthetic group',
      roles: [],
      state: 'FRESH',
      lastError: null,
      snapshot: {
        version: 'synthetic',
        payloadHash: 'synthetic',
        payload: '{}',
        capturedAt: new Date().toISOString(),
      },
    },
  ],
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
}
function serverFixture() {
  const rows = new Map<string, LeafComposerRecord>();
  const save = jest.fn(async (input: LeafComposerMutation) => {
    const record = {
      ...canonicalComposerTarget(input),
      revision: input.expectedRevision + 1,
      state: input.state,
    };
    rows.set(composerTargetKey(input), record);
    return { operationId: input.operationId, records: [record] };
  });
  const transport: ComposerTransport = {
    list: jest.fn(async () => [...rows.values()]),
    save,
    move: jest.fn(async (input) => ({
      operationId: input.operationId,
      records: [
        {
          ...canonicalComposerTarget(input.from),
          revision: input.from.expectedRevision + 1,
          state: { text: '', files: { fileIds: [], pendingPastes: {} } },
        },
        {
          ...canonicalComposerTarget(input.to),
          revision: input.to.expectedRevision + 1,
          state: rows.get(composerTargetKey(input.from))!.state,
        },
      ],
    })),
  };
  return { transport, save };
}

class MemoryComposerRecordStorage implements ComposerRecordStorage {
  readonly records = new Map<string, string>();
  nextWriteError: Error | null = null;
  writeErrorForKey: string | null = null;
  afterWrite: ((key: string, value: string) => void) | null = null;

  private checkWrite(key: string): void {
    if (key === this.writeErrorForKey) {
      this.writeErrorForKey = null;
      throw new Error('LEAF_COMPOSER_STORAGE_FAILED');
    }
    if (this.nextWriteError) {
      const error = this.nextWriteError;
      this.nextWriteError = null;
      throw error;
    }
  }

  async read(key: string): Promise<string | null> {
    return this.records.get(key) ?? null;
  }

  async write(key: string, value: string): Promise<void> {
    this.checkWrite(key);
    this.records.set(key, value);
    this.afterWrite?.(key, value);
  }

  async writeIfCurrent(key: string, expected: string | null, value: string): Promise<boolean> {
    if ((this.records.get(key) ?? null) !== expected) return false;
    this.checkWrite(key);
    this.records.set(key, value);
    this.afterWrite?.(key, value);
    return true;
  }
}

function pauseComposerCommit(storage: MemoryComposerRecordStorage, ordinal = 1) {
  const committed = deferred<void>();
  const released = deferred<void>();
  const writeIfCurrent = storage.writeIfCurrent.bind(storage);
  const spy = jest.spyOn(storage, 'writeIfCurrent').mockImplementation(async (...args) => {
    const matched = await writeIfCurrent(...args);
    if (matched && --ordinal === 0) {
      committed.resolve();
      await released.promise;
    }
    return matched;
  });
  return {
    committed: committed.promise,
    release: () => released.resolve(),
    restore: () => spy.mockRestore(),
  };
}

async function storeLegacyComposerSnapshot(
  accountId: string,
  rawKey: string,
  snapshot: unknown,
  persist = true,
): Promise<{ storageKey: string; serialized: string }> {
  const storageKey = `leaf:v1:${encodeURIComponent(accountId)}:composer-v1`;
  const key = await webcrypto.subtle.importKey(
    'raw',
    Buffer.from(rawKey, 'base64'),
    'AES-GCM',
    false,
    ['encrypt'],
  );
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode(JSON.stringify(snapshot));
  const ciphertext = await webcrypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(storageKey) },
    key,
    plaintext,
  );
  const serialized = JSON.stringify({
    version: 1,
    accountId,
    iv: Buffer.from(iv).toString('base64'),
    ciphertext: Buffer.from(ciphertext).toString('base64'),
  });
  if (persist) localStorage.setItem(storageKey, serialized);
  return { storageKey, serialized };
}

describe('hydrated native composer persistence with real AES cache and session registry', () => {
  const keyA = Buffer.from(webcrypto.getRandomValues(new Uint8Array(32))).toString('base64');
  const keyB = Buffer.from(webcrypto.getRandomValues(new Uint8Array(32))).toString('base64');
  let cache: LeafCache;
  let composerStorage: MemoryComposerRecordStorage;
  beforeEach(() => {
    localStorage.clear();
    composerStorage = new MemoryComposerRecordStorage();
    cache = new LeafCache(localStorage, webcrypto as Crypto, composerStorage);
  });
  afterEach(() => {
    lockActiveLeafSession();
    cache.lock();
  });
  async function login(id = 'A') {
    beginLeafSession(id);
    await cache.unlock(id, id === 'A' ? keyA : keyB);
  }

  test('hydrates and retains more than 1000 cloud drafts through offline recovery', async () => {
    await login();
    const records: LeafComposerRecord[] = Array.from({ length: 1001 }, (_, index) => ({
      room: target.room,
      slot: { kind: 'conversation', id: crypto.randomUUID() },
      revision: 1,
      state: { ...state, text: `Synthetic draft ${index}` },
    }));
    const fixture = serverFixture();
    fixture.transport.list = jest.fn(async () => records);
    const controller = new LeafComposerController(cache, fixture.transport);
    await controller.initialize(context('A'));
    expect(controller.read(controller.capture(records[1000]))).toEqual(records[1000].state);
    const retained = await cache.read<{ records: LeafComposerRecord[] }>('A', 'composer-v1');
    expect(retained?.records).toHaveLength(1001);
    controller.lock();

    fixture.transport.list = jest.fn(async () => {
      throw new AxiosError('offline');
    });
    const recovered = new LeafComposerController(cache, fixture.transport);
    await recovered.initialize(context('A'));
    expect(recovered.read(recovered.capture(records[0]))).toEqual(records[0].state);
    expect(recovered.read(recovered.capture(records[1000]))).toEqual(records[1000].state);
    recovered.lock();
  });

  test('retains the observed durable version across an authenticated same-account key refresh', async () => {
    await login();
    const initial = { version: 1, records: [], operations: [] };
    await cache.write('A', 'composer-v1', initial);
    await cache.unlock('A', keyA);
    const updated = { ...initial, note: 'Synthetic update after context refresh' };
    await expect(cache.write('A', 'composer-v1', updated)).resolves.toBeUndefined();
    await expect(cache.read('A', 'composer-v1')).resolves.toEqual(updated);
  });

  test('retains its committed CAS across a same-account refresh before acknowledgement', async () => {
    await login();
    const initial = { version: 1, records: [state], operations: [] };
    const candidate = {
      ...initial,
      records: [state, { ...state, text: 'Synthetic second record' }],
    };
    await cache.write('A', 'composer-v1', initial);
    const gate = pauseComposerCommit(composerStorage);
    const interrupted = cache.write('A', 'composer-v1', candidate);
    try {
      await gate.committed;
      const committed = composerStorage.records.get('leaf:v1:A:composer-v1');
      await cache.unlock('A', keyA);
      gate.release();
      await expect(interrupted).rejects.toThrow('LEAF_CACHE_LOCKED');
      expect(composerStorage.records.get('leaf:v1:A:composer-v1')).toBe(committed);
      // No intervening read may rebase the observed version before this retry.
      await expect(cache.write('A', 'composer-v1', candidate)).resolves.toBeUndefined();
      await expect(cache.read('A', 'composer-v1')).resolves.toEqual(candidate);
    } finally {
      gate.release();
      gate.restore();
    }
  });

  test.each(['lock', 'other-account', 'account-roundtrip'] as const)(
    'does not adopt an old committed CAS after a %s binding change',
    async (change) => {
      await login();
      const initial = { version: 1, records: [state], operations: [] };
      await cache.write('A', 'composer-v1', initial);
      const gate = pauseComposerCommit(composerStorage);
      const interrupted = cache.write('A', 'composer-v1', initial);
      try {
        await gate.committed;
        const committed = composerStorage.records.get('leaf:v1:A:composer-v1');
        if (change === 'lock') {
          cache.lock();
          await cache.unlock('A', keyA);
        } else {
          await cache.unlock('B', keyB);
          await cache.write('B', 'composer-v1', { account: 'Synthetic B record' });
          if (change === 'account-roundtrip') await cache.unlock('A', keyA);
        }
        const otherAccount = composerStorage.records.get('leaf:v1:B:composer-v1');
        gate.release();
        await expect(interrupted).rejects.toThrow('LEAF_CACHE_LOCKED');
        expect(composerStorage.records.get('leaf:v1:B:composer-v1')).toBe(otherAccount);
        if (change === 'other-account') await cache.unlock('A', keyA);
        await expect(cache.write('A', 'composer-v1', initial)).rejects.toThrow(
          'LEAF_COMPOSER_STORAGE_CONFLICT',
        );
        expect(composerStorage.records.get('leaf:v1:A:composer-v1')).toBe(committed);
        await expect(cache.read('A', 'composer-v1')).resolves.toEqual(initial);
      } finally {
        gate.release();
        gate.restore();
      }
    },
  );

  test('does not overwrite an external writer after its own CAS and same-account refresh', async () => {
    await login();
    const initial = { version: 1, records: [state], operations: [] };
    await cache.write('A', 'composer-v1', initial);
    const otherCache = new LeafCache(localStorage, webcrypto as Crypto, composerStorage);
    const gate = pauseComposerCommit(composerStorage);
    const interrupted = cache.write('A', 'composer-v1', initial);
    try {
      await gate.committed;
      await cache.unlock('A', keyA);
      await otherCache.unlock('A', keyA);
      await otherCache.read('A', 'composer-v1');
      const winner = { ...initial, records: [{ ...state, text: 'Synthetic external winner' }] };
      await otherCache.write('A', 'composer-v1', winner);
      const committed = composerStorage.records.get('leaf:v1:A:composer-v1');
      gate.release();
      await expect(interrupted).rejects.toThrow('LEAF_CACHE_LOCKED');
      await expect(cache.write('A', 'composer-v1', initial)).rejects.toThrow(
        'LEAF_COMPOSER_STORAGE_CONFLICT',
      );
      expect(composerStorage.records.get('leaf:v1:A:composer-v1')).toBe(committed);
      await expect(cache.read('A', 'composer-v1')).resolves.toEqual(winner);
    } finally {
      gate.release();
      gate.restore();
      otherCache.lock();
    }
  });

  test('retains a committed legacy migration interrupted by a same-account refresh', async () => {
    await login();
    const legacy = { version: 1, records: [state], operations: [] };
    const { storageKey, serialized } = await storeLegacyComposerSnapshot('A', keyA, legacy);
    const gate = pauseComposerCommit(composerStorage);
    const interrupted = cache.read('A', 'composer-v1');
    try {
      await gate.committed;
      await cache.unlock('A', keyA);
      gate.release();
      await expect(interrupted).rejects.toThrow('LEAF_CACHE_LOCKED');
      expect(composerStorage.records.get(storageKey)).toBe(serialized);
      expect(localStorage.getItem(storageKey)).toBe(serialized);
      await expect(cache.read('A', 'composer-v1')).resolves.toEqual(legacy);
      await expect(cache.write('A', 'composer-v1', legacy)).resolves.toBeUndefined();
      expect(localStorage.getItem(storageKey)).toBeNull();
    } finally {
      gate.release();
      gate.restore();
    }
  });

  test.each([1, 2])(
    'retries a same-account refresh after committed controller persistence %i without duplicating ACKs',
    async (ordinal) => {
      await login();
      const fixture = serverFixture();
      const controller = new LeafComposerController(cache, fixture.transport);
      await controller.initialize(context('A'));
      const gate = pauseComposerCommit(composerStorage, ordinal);
      const written = controller.write(controller.capture(target), state);
      try {
        await gate.committed;
        await cache.unlock('A', keyA);
        controller.updateContext(context('A'));
        gate.release();
        await written;
        expect(fixture.save).toHaveBeenCalledTimes(1);
        expect(controller.read(controller.capture(target))).toEqual(state);
        expect(controller.getStatus()).toBe('cloud-confirmed');
        const retained = await cache.read<{ operations: { kind: 'save' | 'move' }[] }>(
          'A',
          'composer-v1',
        );
        expect(retained?.operations).toEqual([]);
      } finally {
        gate.release();
        gate.restore();
        controller.lock();
      }
    },
  );

  test('a new authenticated lifetime must read an existing durable version before overwriting it', async () => {
    await login();
    const initial = { version: 1, records: [], operations: [] };
    await cache.write('A', 'composer-v1', initial);
    cache.lock();
    await cache.unlock('A', keyA);
    await expect(cache.write('A', 'composer-v1', initial)).rejects.toThrow(
      'LEAF_COMPOSER_STORAGE_CONFLICT',
    );
    await expect(cache.read('A', 'composer-v1')).resolves.toEqual(initial);
    await expect(cache.write('A', 'composer-v1', initial)).resolves.toBeUndefined();
  });

  test('migrates encrypted legacy snapshots and initializes when localStorage writes hit quota', async () => {
    await login();
    const legacy = { version: 1, records: [], operations: [] };
    const { storageKey, serialized } = await storeLegacyComposerSnapshot('A', keyA, legacy);

    expect(await cache.read('A', 'composer-v1')).toEqual(legacy);
    expect(composerStorage.records.get(storageKey)).toBe(serialized);
    expect(localStorage.getItem(storageKey)).toBeNull();

    const originalSetItem = localStorage.setItem;
    const setItem = jest.fn(() => {
      throw new DOMException('Storage quota exceeded', 'QuotaExceededError');
    });
    Object.defineProperty(localStorage, 'setItem', { value: setItem, configurable: true });
    const fixture = serverFixture();
    const controller = new LeafComposerController(cache, fixture.transport);
    try {
      await expect(controller.initialize(context('A'))).resolves.toBeUndefined();
      expect(controller.getStatus()).toBe('cloud-confirmed');
      expect(setItem).not.toHaveBeenCalled();
      expect(await cache.read('A', 'composer-v1')).toEqual(legacy);
    } finally {
      Object.defineProperty(localStorage, 'setItem', {
        value: originalSetItem,
        configurable: true,
      });
    }
  });

  test('retains legacy ciphertext when composer storage migration fails and retries it intact', async () => {
    await login();
    const legacy = { version: 1, records: [], operations: [] };
    const { storageKey, serialized } = await storeLegacyComposerSnapshot('A', keyA, legacy);
    composerStorage.nextWriteError = new DOMException(
      'Storage quota exceeded',
      'QuotaExceededError',
    );

    await expect(cache.read('A', 'composer-v1')).rejects.toMatchObject({
      name: 'QuotaExceededError',
    });
    expect(localStorage.getItem(storageKey)).toBe(serialized);
    expect(composerStorage.records.has(storageKey)).toBe(false);

    expect(await cache.read('A', 'composer-v1')).toEqual(legacy);
    expect(localStorage.getItem(storageKey)).toBeNull();
    expect(composerStorage.records.get(storageKey)).toBe(serialized);
  });

  test('keeps a legacy tab update made during migration and migrates the new ciphertext', async () => {
    await login();
    const { storageKey } = await storeLegacyComposerSnapshot('A', keyA, {
      version: 1,
      records: [],
      operations: [],
    });
    const newer = await storeLegacyComposerSnapshot(
      'A',
      keyA,
      { version: 1, records: [], operations: [], note: 'new legacy update' },
      false,
    );
    composerStorage.afterWrite = (key) => {
      if (key !== storageKey) return;
      composerStorage.afterWrite = null;
      localStorage.setItem(storageKey, newer.serialized);
    };

    await expect(cache.read('A', 'composer-v1')).resolves.toEqual({
      version: 1,
      records: [],
      operations: [],
      note: 'new legacy update',
    });
    expect(composerStorage.records.get(storageKey)).toBe(newer.serialized);
    expect(localStorage.getItem(storageKey)).toBeNull();
  });

  test('does not let a delayed stale migration overwrite a newer tab snapshot', async () => {
    await login();
    const oldSnapshot = await storeLegacyComposerSnapshot('A', keyA, {
      version: 1,
      records: [],
      operations: [],
      note: 'old tab snapshot',
    });
    const newerSnapshot = await storeLegacyComposerSnapshot(
      'A',
      keyA,
      { version: 1, records: [], operations: [], note: 'new tab snapshot' },
      false,
    );
    const decryptStarted = deferred<void>();
    const releaseDecrypt = deferred<void>();
    const delayedSubtle = new Proxy(webcrypto.subtle, {
      get(target, property) {
        if (property === 'decrypt') {
          return async (...args: Parameters<SubtleCrypto['decrypt']>) => {
            decryptStarted.resolve();
            await releaseDecrypt.promise;
            return Reflect.apply(target.decrypt, target, args);
          };
        }
        const value = Reflect.get(target, property, target) as unknown;
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const delayedCrypto = {
      subtle: delayedSubtle,
      getRandomValues: webcrypto.getRandomValues.bind(webcrypto),
    } as unknown as Crypto;
    const staleCache = new LeafCache(localStorage, delayedCrypto, composerStorage);
    const newerCache = new LeafCache(localStorage, webcrypto as Crypto, composerStorage);
    await staleCache.unlock('A', keyA);
    await newerCache.unlock('A', keyA);

    try {
      const delayedRead = staleCache.read('A', 'composer-v1');
      await decryptStarted.promise;
      localStorage.setItem(oldSnapshot.storageKey, newerSnapshot.serialized);
      await expect(newerCache.read('A', 'composer-v1')).resolves.toEqual({
        version: 1,
        records: [],
        operations: [],
        note: 'new tab snapshot',
      });

      releaseDecrypt.resolve();
      await expect(delayedRead).resolves.toEqual({
        version: 1,
        records: [],
        operations: [],
        note: 'new tab snapshot',
      });
      expect(composerStorage.records.get(oldSnapshot.storageKey)).toBe(newerSnapshot.serialized);
      expect(localStorage.getItem(oldSnapshot.storageKey)).toBeNull();
    } finally {
      releaseDecrypt.resolve();
      staleCache.lock();
      newerCache.lock();
    }
  });

  test('rejects a stale composer write after another tab commits a newer snapshot', async () => {
    await login();
    const otherCache = new LeafCache(localStorage, webcrypto as Crypto, composerStorage);
    await otherCache.unlock('A', keyA);
    const original = { version: 1, records: [], operations: [], note: 'original' };
    await cache.write('A', 'composer-v1', original);
    await cache.read('A', 'composer-v1');
    await otherCache.read('A', 'composer-v1');

    const newer = { ...original, note: 'newer tab write' };
    const stale = { ...original, note: 'stale tab write' };
    try {
      await cache.write('A', 'composer-v1', newer);
      await expect(otherCache.write('A', 'composer-v1', stale)).rejects.toThrow(
        'LEAF_COMPOSER_STORAGE_CONFLICT',
      );
      await expect(cache.read('A', 'composer-v1')).resolves.toEqual(newer);
    } finally {
      otherCache.lock();
    }
  });

  test('does not replace a legacy update that arrives while preserving unreadable ciphertext', async () => {
    await login();
    const { storageKey } = await storeLegacyComposerSnapshot('A', keyA, {
      version: 1,
      records: [],
      operations: [],
    });
    const newer = await storeLegacyComposerSnapshot(
      'A',
      keyA,
      { version: 1, records: [], operations: [], note: 'new legacy update' },
      false,
    );
    await cache.unlock('A', keyB);
    composerStorage.afterWrite = (key) => {
      if (!key.startsWith(`${storageKey}:preserved:`)) return;
      composerStorage.afterWrite = null;
      localStorage.setItem(storageKey, newer.serialized);
    };

    await expect(cache.preserveUnreadable('A', 'composer-v1')).rejects.toThrow(
      'LEAF_COMPOSER_STORAGE_CONFLICT',
    );
    expect(localStorage.getItem(storageKey)).toBe(newer.serialized);
  });

  test('retains and rehydrates a legacy update that races a new composer write', async () => {
    await login();
    await cache.read('A', 'composer-v1');
    const newer = await storeLegacyComposerSnapshot(
      'A',
      keyA,
      { version: 1, records: [], operations: [], note: 'new legacy update' },
      false,
    );
    composerStorage.afterWrite = (key) => {
      if (key !== newer.storageKey) return;
      composerStorage.afterWrite = null;
      localStorage.setItem(newer.storageKey, newer.serialized);
    };

    await expect(
      cache.write('A', 'composer-v1', { version: 1, records: [], operations: [], note: 'stale' }),
    ).rejects.toThrow('LEAF_COMPOSER_STORAGE_CONFLICT');
    expect(localStorage.getItem(newer.storageKey)).toBe(newer.serialized);
    await expect(cache.read('A', 'composer-v1')).resolves.toEqual({
      version: 1,
      records: [],
      operations: [],
      note: 'new legacy update',
    });
    expect(localStorage.getItem(newer.storageKey)).toBeNull();
  });

  test('does not delete the active composer record when IndexedDB is unavailable', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
    Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: undefined });
    const fallbackCache = new LeafCache(localStorage, webcrypto as Crypto);
    try {
      await fallbackCache.unlock('A', keyA);
      const snapshot = { version: 1, records: [], operations: [] };
      await fallbackCache.write('A', 'composer-v1', snapshot);
      expect(localStorage.getItem('leaf:v1:A:composer-v1')).not.toBeNull();
      await expect(fallbackCache.read('A', 'composer-v1')).resolves.toEqual(snapshot);
      expect(localStorage.getItem('leaf:v1:A:composer-v1')).not.toBeNull();
    } finally {
      fallbackCache.lock();
      if (descriptor) Object.defineProperty(globalThis, 'indexedDB', descriptor);
      else Reflect.deleteProperty(globalThis, 'indexedDB');
    }
  });

  test('keeps the preserved warning marker in durable composer storage across cache reloads', async () => {
    await login();
    const { storageKey, serialized } = await storeLegacyComposerSnapshot('A', keyA, {
      version: 1,
      records: [],
      operations: [],
    });
    await cache.unlock('A', keyB);

    await cache.preserveUnreadable('A', 'composer-v1');

    expect(composerStorage.records.get(`${storageKey}:preserved`)).toBe('true');
    expect(localStorage.getItem(storageKey)).toBeNull();
    const archiveKey = [...composerStorage.records.keys()].find((key) =>
      key.startsWith(`${storageKey}:preserved:`),
    );
    expect(JSON.parse(composerStorage.records.get(archiveKey!)!)).toEqual({
      storageKey,
      serialized,
    });

    const reloadedCache = new LeafCache(localStorage, webcrypto as Crypto, composerStorage);
    await reloadedCache.unlock('A', keyB);
    await expect(reloadedCache.hasPreserved('A', 'composer-v1')).resolves.toBe(true);
  });

  test('retains the legacy source if the durable preserved marker cannot be committed', async () => {
    await login();
    const { storageKey, serialized } = await storeLegacyComposerSnapshot('A', keyA, {
      version: 1,
      records: [],
      operations: [],
    });
    await cache.unlock('A', keyB);
    composerStorage.writeErrorForKey = `${storageKey}:preserved`;

    await expect(cache.preserveUnreadable('A', 'composer-v1')).rejects.toThrow(
      'LEAF_COMPOSER_STORAGE_FAILED',
    );

    expect(localStorage.getItem(storageKey)).toBe(serialized);
    expect(composerStorage.records.has(`${storageKey}:preserved`)).toBe(false);
    expect(
      [...composerStorage.records.keys()].some((key) => key.startsWith(`${storageKey}:preserved:`)),
    ).toBe(true);
  });

  test('fails closed on an invalid persistent record instead of falling back to the legacy snapshot', async () => {
    await login();
    const { storageKey, serialized } = await storeLegacyComposerSnapshot('A', keyA, {
      version: 1,
      records: [],
      operations: [],
    });
    composerStorage.records.set(storageKey, { corrupt: true } as unknown as string);
    const fixture = serverFixture();
    const controller = new LeafComposerController(cache, fixture.transport);
    const failureLog = jest.spyOn(console, 'error').mockImplementation(() => {});

    try {
      await expect(controller.initialize(context('A'))).rejects.toThrow(
        'LEAF_COMPOSER_STORAGE_INVALID',
      );
      expect(fixture.transport.list).not.toHaveBeenCalled();
      expect(localStorage.getItem(storageKey)).toBe(serialized);
      expect(failureLog.mock.calls[0]).toEqual([
        'LEAF_COMPOSER_FAILURE {"stage":"cache-read","kind":"exception","errorCode":"LEAF_COMPOSER_STORAGE_INVALID","revisionConflict":false}',
      ]);
      expect(JSON.stringify(failureLog.mock.calls)).not.toContain('corrupt');
    } finally {
      failureLog.mockRestore();
    }
  });

  test('reports composer storage quota failure without replacing the previous snapshot and retries', async () => {
    await login();
    const original = { version: 1, records: [], operations: [] };
    await cache.write('A', 'composer-v1', original);
    composerStorage.nextWriteError = new DOMException(
      'Storage quota exceeded',
      'QuotaExceededError',
    );
    const fixture = serverFixture();
    const controller = new LeafComposerController(cache, fixture.transport);

    await expect(controller.initialize(context('A'))).rejects.toMatchObject({
      name: 'QuotaExceededError',
    });
    expect(controller.getStatus()).toBe('failed');
    expect(await cache.read('A', 'composer-v1')).toEqual(original);
    expect(fixture.save).not.toHaveBeenCalled();

    await expect(controller.initialize(context('A'))).resolves.toBeUndefined();
    expect(controller.getStatus()).toBe('cloud-confirmed');
    expect(fixture.save).not.toHaveBeenCalled();
  });

  function rejection(status = 409, code = 'COMPOSER_REVISION_CONFLICT') {
    return new AxiosError('Synthetic rejected operation', undefined, undefined, undefined, {
      status,
      statusText: 'Rejected',
      headers: {},
      config: { headers: new AxiosHeaders() },
      data: { error_code: code },
    });
  }

  async function conflictingSave(cloudRevision = 2, sameState = false) {
    await login();
    const candidate: LeafComposerRecord = { ...target, revision: 1, state };
    const operation = {
      kind: 'save' as const,
      input: { ...target, state, expectedRevision: 0, operationId: crypto.randomUUID() },
    };
    const cloud = {
      ...candidate,
      revision: cloudRevision,
      state: sameState ? state : { ...state, text: 'Synthetic cloud draft' },
    };
    await cache.write('A', 'composer-v1', {
      version: 1,
      records: [candidate],
      operations: [operation],
    });
    const fixture = serverFixture();
    fixture.transport.list = jest.fn(async () => [cloud]);
    fixture.save.mockRejectedValue(rejection());
    const controller = new LeafComposerController(cache, fixture.transport);
    await controller.initialize(context('A'));
    return { controller, fixture, candidate, operation, cloud };
  }

  test('reload without typing retains a confirmed conflict without posting the stale operation again', async () => {
    const { controller, fixture, candidate, operation } = await conflictingSave();
    expect(fixture.save).toHaveBeenCalledTimes(1);
    controller.lock();
    await controller.initialize(context('A'));
    await expect(controller.replay()).rejects.toThrow();
    expect(fixture.save).toHaveBeenCalledTimes(1);
    expect(controller.getStatus()).toBe('conflict');
    expect(controller.getConflicts()).toEqual([
      { id: operation.input.operationId, targets: [operation.input] },
    ]);
    const cached = await cache.read<{
      records: LeafComposerRecord[];
      operations: (typeof operation)[];
    }>('A', 'composer-v1');
    expect(cached?.records).toEqual([candidate]);
    expect(cached?.operations).toEqual([operation]);
    expect(() => controller.capture(target)).toThrow('LEAF_COMPOSER_REVISION_CONFLICT');
    const other = { ...target, slot: { kind: 'new' as const, index: 1 } };
    expect(controller.isCurrent(controller.capture(other))).toBe(true);
  });

  test('scoped replay preserves an unrelated conflict without rejecting the current draft', async () => {
    const { controller, fixture, operation } = await conflictingSave();
    const current = { ...target, slot: { kind: 'conversation' as const, id: 'current-chat' } };
    const pending = { ...target, slot: { kind: 'pending' as const, index: 0 } };
    const before = await cache.read('A', 'composer-v1');

    await expect(controller.replay([pending, current])).resolves.toBeUndefined();
    expect(controller.isCurrent(controller.capture(current))).toBe(true);
    expect(fixture.save).toHaveBeenCalledTimes(1);
    expect(await cache.read('A', 'composer-v1')).toEqual(before);
    expect(controller.getConflicts()[0].id).toBe(operation.input.operationId);
    await expect(controller.replay([target])).rejects.toThrow();
    await expect(controller.replay()).rejects.toThrow();
    expect(() => controller.capture(target)).toThrow('LEAF_COMPOSER_REVISION_CONFLICT');
  });

  test.each([undefined, 500])(
    'scoped replay and writes isolate an unrelated transport failure (HTTP %s)',
    async (status) => {
      await login();
      const fixture = serverFixture();
      const controller = new LeafComposerController(cache, fixture.transport);
      await controller.initialize(context('A'));
      const failure = status === undefined ? new AxiosError('Synthetic outage') : rejection(status);
      const originalSave = fixture.save.getMockImplementation()!;
      fixture.save.mockImplementation(async (input) => {
        if (composerTargetKey(input) === composerTargetKey(target)) throw failure;
        return originalSave(input);
      });
      await expect(controller.write(controller.capture(target), state)).rejects.toBe(failure);
      const failedOperation = fixture.save.mock.calls[0][0];
      const retained = await cache.read('A', 'composer-v1');
      const current = { ...target, slot: { kind: 'new' as const, index: 1 } };

      await expect(controller.replay([current])).resolves.toBeUndefined();
      expect(fixture.save).toHaveBeenCalledTimes(1);
      expect(await cache.read('A', 'composer-v1')).toEqual(retained);
      expect(controller.getStatus()).toBe('local');
      await expect(controller.write(controller.capture(current), state)).resolves.toBeUndefined();
      expect(controller.getStatus()).toBe('local');
      expect(controller.read(controller.capture(current))).toEqual(state);
      const cached = await cache.read<{ operations: { input: LeafComposerMutation }[] }>(
        'A',
        'composer-v1',
      );
      expect(cached?.operations.map((operation) => operation.input)).toEqual([failedOperation]);
      await expect(controller.replay([target])).rejects.toBe(failure);
      await expect(controller.replay()).rejects.toBe(failure);
      fixture.save.mockImplementation(originalSave);
      await controller.replay();
      expect(fixture.save.mock.calls.at(-1)?.[0]).toEqual(failedOperation);
      expect(controller.getStatus()).toBe('cloud-confirmed');
    },
  );

  test('scoped replay includes both endpoints of an atomic move and retains its operation identity', async () => {
    await login();
    const fixture = serverFixture();
    const controller = new LeafComposerController(cache, fixture.transport);
    await controller.initialize(context('A'));
    await controller.write(controller.capture(target), state);
    const destination = { ...target, slot: { kind: 'pending' as const, index: 0 } };
    const move = jest.spyOn(fixture.transport, 'move');
    move.mockRejectedValueOnce(new AxiosError('Synthetic move outage'));
    await expect(
      controller.move(controller.capture(target), controller.capture(destination)),
    ).rejects.toThrow();
    const operation = move.mock.calls[0][0];
    await controller.replay([destination]);
    expect(move).toHaveBeenCalledTimes(2);
    expect(move.mock.calls[1][0]).toEqual(operation);
    expect(controller.read(controller.capture(target)).text).toBe('');
    expect(controller.read(controller.capture(destination))).toEqual(state);
    expect(controller.getStatus()).toBe('cloud-confirmed');
  });

  test('scoped replay retains transitive move dependencies and rejects their failed source save', async () => {
    await login();
    const middle = { ...target, slot: { kind: 'pending' as const, index: 0 } };
    const destination = {
      ...target,
      slot: { kind: 'conversation' as const, id: crypto.randomUUID() },
    };
    const save = {
      kind: 'save' as const,
      input: { ...target, state, expectedRevision: 0, operationId: crypto.randomUUID() },
    };
    const move = (from: LeafComposerTarget, to: LeafComposerTarget) => ({
      kind: 'move' as const,
      input: {
        operationId: crypto.randomUUID(),
        from: { ...from, expectedRevision: 1 },
        to: { ...to, expectedRevision: 0 },
      },
    });
    const operations = [save, move(target, middle), move(middle, destination)];
    await cache.write('A', 'composer-v1', {
      version: 1,
      records: [target, middle, destination].map((entry) => ({ ...entry, revision: 1, state })),
      operations,
    });
    const fixture = serverFixture();
    fixture.transport.list = jest.fn(async () => {
      throw new AxiosError('Synthetic offline');
    });
    const failure = new AxiosError('Synthetic source save failure');
    fixture.save.mockRejectedValue(failure);
    const controller = new LeafComposerController(cache, fixture.transport);
    await controller.initialize(context('A'));
    await expect(controller.replay([destination])).rejects.toBe(failure);
    expect(fixture.save).toHaveBeenCalledWith(save.input);
    expect(fixture.transport.move).not.toHaveBeenCalled();
    expect(
      (await cache.read<{ operations: typeof operations }>('A', 'composer-v1'))?.operations,
    ).toEqual(operations);
  });

  test('a read-only reload with no pending operations never posts or moves its draft', async () => {
    await login();
    const cloud = { ...target, revision: 4, state };
    await cache.write('A', 'composer-v1', { version: 1, records: [cloud], operations: [] });
    const fixture = serverFixture();
    fixture.transport.list = jest.fn(async () => [cloud]);
    const controller = new LeafComposerController(cache, fixture.transport);
    await controller.initialize(context('A'));
    const lease = controller.capture(target);
    await controller.write(lease, controller.read(lease));
    expect(fixture.save).not.toHaveBeenCalled();
    expect(fixture.transport.move).not.toHaveBeenCalled();
    expect(controller.read(lease)).toEqual(state);
  });

  test('durable conflicts preserve linked moves while unrelated outbox saves still replay', async () => {
    await login();
    const destination = { ...target, slot: { kind: 'pending' as const, index: 0 } };
    const unrelated = { ...target, slot: { kind: 'new' as const, index: 1 } };
    const move = {
      kind: 'move' as const,
      input: {
        operationId: crypto.randomUUID(),
        from: { ...target, expectedRevision: 1 },
        to: { ...destination, expectedRevision: 0 },
      },
    };
    const save = {
      kind: 'save' as const,
      input: { ...unrelated, state, expectedRevision: 0, operationId: crypto.randomUUID() },
    };
    const records = [
      { ...target, state, revision: 1 },
      { ...destination, state: { ...state, text: 'Destination retained' }, revision: 0 },
      { ...unrelated, state, revision: 1 },
    ];
    await cache.write('A', 'composer-v1', {
      version: 1,
      records,
      operations: [move, save],
      revisionConflicts: [move.input.operationId],
    });
    const fixture = serverFixture();
    const controller = new LeafComposerController(cache, fixture.transport);
    await controller.initialize(context('A'));
    expect(fixture.transport.move).not.toHaveBeenCalled();
    expect(fixture.save).toHaveBeenCalledTimes(1);
    expect(fixture.save).toHaveBeenCalledWith(save.input);
    const retained = await cache.read<{
      records: LeafComposerRecord[];
      operations: (typeof move)[];
      revisionConflicts: string[];
    }>('A', 'composer-v1');
    expect(retained?.operations).toEqual([move]);
    expect(retained?.revisionConflicts).toEqual([move.input.operationId]);
    expect(retained?.records).toEqual(expect.arrayContaining(records.slice(0, 2)));
    expect(() => controller.capture(target)).toThrow('LEAF_COMPOSER_REVISION_CONFLICT');
    expect(() => controller.capture(destination)).toThrow('LEAF_COMPOSER_REVISION_CONFLICT');
  });

  test('a conflict marker referencing no retained operation fails closed without cache writes', async () => {
    await login();
    const envelope = {
      version: 1,
      records: [{ ...target, revision: 1, state }],
      operations: [],
      revisionConflicts: [crypto.randomUUID()],
    };
    await cache.write('A', 'composer-v1', envelope);
    const fixture = serverFixture();
    const controller = new LeafComposerController(cache, fixture.transport);
    const write = jest.spyOn(cache, 'write');
    await expect(controller.initialize(context('A'))).rejects.toThrow(
      'LEAF_COMPOSER_CONFLICT_INVALID',
    );
    expect(write).not.toHaveBeenCalled();
    expect(fixture.save).not.toHaveBeenCalled();
    expect(await cache.read('A', 'composer-v1')).toEqual(envelope);
  });

  test('invalid cloud records report only a safe stage and schema summary while retaining local drafts', async () => {
    await login();
    const envelope = {
      version: 1,
      records: [{ ...target, revision: 1, state }],
      operations: [],
    };
    await cache.write('A', 'composer-v1', envelope);
    const originalCiphertext = composerStorage.records.get('leaf:v1:A:composer-v1');
    const fixture = serverFixture();
    const privatePasteKey = 'private-file-id-should-not-be-logged';
    const privatePasteText = 'private paste body should not be logged';
    fixture.transport.list = jest.fn(
      async () =>
        [
          {
            ...target,
            revision: 1,
            state: {
              text: 'private cloud draft should not be logged',
              files: {
                fileIds: [],
                pendingPastes: {
                  [privatePasteKey]: { text: privatePasteText, selectionStart: 'invalid' },
                },
              },
            },
          },
        ] as unknown as LeafComposerRecord[],
    );
    const controller = new LeafComposerController(cache, fixture.transport);
    const failureLog = jest.spyOn(console, 'error').mockImplementation(() => {});

    try {
      await expect(controller.initialize(context('A'))).rejects.toThrow();
      expect(failureLog).toHaveBeenCalledTimes(1);
      expect(failureLog.mock.calls[0]).toEqual([
        'LEAF_COMPOSER_FAILURE {"stage":"cloud-validation","kind":"schema","issueCount":1,"issueCodes":["invalid_type"],"fields":["state.files.pendingPastes.selectionStart"],"revisionConflict":false}',
      ]);
      expect(JSON.stringify(failureLog.mock.calls)).not.toContain(privatePasteKey);
      expect(JSON.stringify(failureLog.mock.calls)).not.toContain(privatePasteText);
      expect(JSON.stringify(failureLog.mock.calls)).not.toContain(
        'private cloud draft should not be logged',
      );
      expect(composerStorage.records.get('leaf:v1:A:composer-v1')).toBe(originalCiphertext);
      expect(await cache.read('A', 'composer-v1')).toEqual(envelope);
      expect(fixture.save).not.toHaveBeenCalled();
      expect(fixture.transport.move).not.toHaveBeenCalled();
    } finally {
      failureLog.mockRestore();
    }
  });

  test('a failed conflict-marker write reports failure without discarding the original outbox', async () => {
    await login();
    const operation = {
      kind: 'save' as const,
      input: { ...target, state, expectedRevision: 0, operationId: crypto.randomUUID() },
    };
    const envelope = {
      version: 1,
      records: [{ ...target, state, revision: 1 }],
      operations: [operation],
    };
    await cache.write('A', 'composer-v1', envelope);
    const fixture = serverFixture();
    fixture.save.mockRejectedValue(rejection());
    const controller = new LeafComposerController(cache, fixture.transport);
    const persist = cache.write.bind(cache);
    const write = jest
      .spyOn(cache, 'write')
      .mockImplementationOnce(persist)
      .mockRejectedValueOnce(new Error('QuotaExceededError'));
    await expect(controller.initialize(context('A'))).rejects.toThrow('QuotaExceededError');
    write.mockRestore();
    expect(controller.getStatus()).toBe('failed');
    expect(await cache.read('A', 'composer-v1')).toEqual(envelope);
    expect(fixture.save).toHaveBeenCalledTimes(1);
  });

  test('a stale save blocks only its target, retains its complete operation, and admits another scoped chat', async () => {
    const { controller, operation, candidate } = await conflictingSave();
    expect(controller.getStatus()).toBe('conflict');
    expect(() => controller.capture(target)).toThrow('LEAF_COMPOSER_REVISION_CONFLICT');
    const other = { ...target, slot: { kind: 'conversation' as const, id: crypto.randomUUID() } };
    expect(controller.isCurrent(controller.capture(other))).toBe(true);
    const envelope = await cache.read<{
      records: LeafComposerRecord[];
      operations: (typeof operation)[];
    }>('A', 'composer-v1');
    expect(envelope?.operations).toEqual([operation]);
    expect(envelope?.records).toContainEqual(candidate);
  });

  test('matching state at expected revision plus one is never guessed to be an idempotent acknowledgement', async () => {
    const { controller, fixture, operation } = await conflictingSave(1, true);
    expect(controller.getStatus()).toBe('conflict');
    expect(fixture.save).toHaveBeenCalledWith(operation.input);
    expect(
      (await cache.read<{ operations: (typeof operation)[] }>('A', 'composer-v1'))?.operations,
    ).toEqual([operation]);
  });

  test('a genuine idempotent ACK retires only its operation without rolling back a newer authenticated cloud revision', async () => {
    await login();
    const operation = {
      kind: 'save',
      input: { ...target, state, expectedRevision: 0, operationId: crypto.randomUUID() },
    };
    const candidate = { ...target, state, revision: 1 };
    const cloud = {
      ...candidate,
      revision: 3,
      state: { ...state, text: 'Synthetic newer cloud draft' },
    };
    await cache.write('A', 'composer-v1', {
      version: 1,
      records: [candidate],
      operations: [operation],
    });
    const fixture = serverFixture();
    fixture.transport.list = jest.fn(async () => [cloud]);
    fixture.save.mockResolvedValueOnce({
      operationId: operation.input.operationId,
      records: [candidate],
    });
    const controller = new LeafComposerController(cache, fixture.transport);
    await controller.initialize(context('A'));
    const lease = controller.capture(target);
    expect(controller.read(lease)).toEqual(cloud.state);
    expect(
      (await cache.read<{ operations: (typeof operation)[] }>('A', 'composer-v1'))?.operations,
    ).toEqual([]);
    await controller.write(lease, { ...state, text: 'Synthetic next edit' });
    expect(fixture.save.mock.calls[1][0].expectedRevision).toBe(3);
  });

  test('recovers a conflict when the cloud has more than 1000 drafts', async () => {
    const { controller, fixture, operation, cloud } = await conflictingSave();
    const extra: LeafComposerRecord[] = Array.from({ length: 1000 }, () => ({
      ...cloud,
      slot: { kind: 'conversation', id: crypto.randomUUID() },
    }));
    fixture.transport.list = jest.fn(async () => [cloud, ...extra]);
    await expect(
      controller.recoverConflict(operation.input.operationId, 'cloud'),
    ).resolves.toBeUndefined();
    expect(controller.read(controller.capture(target))).toEqual(cloud.state);
  });

  test('an explicit cloud choice retains all original pending data and survives reinitialization without cloud writes', async () => {
    const { controller, fixture, operation, candidate, cloud } = await conflictingSave();
    await controller.recoverConflict(operation.input.operationId, 'cloud');
    expect(controller.read(controller.capture(target))).toEqual(cloud.state);
    const envelope = await cache.read<{
      operations: (typeof operation)[];
      recoveries: { choice: string; candidates: LeafComposerRecord[] }[];
    }>('A', 'composer-v1');
    expect(envelope?.operations).toEqual([operation]);
    expect(envelope?.recoveries[0].candidates).toEqual([candidate]);
    expect(envelope?.recoveries[0].choice).toBe('cloud');
    controller.lock();
    await controller.initialize(context('A'));
    expect(controller.read(controller.capture(target))).toEqual(cloud.state);
    expect(fixture.save).toHaveBeenCalledTimes(1);
  });

  test('an explicit local choice edits only its encrypted branch and retains the original cloud and pending data', async () => {
    const { controller, fixture, operation, candidate, cloud } = await conflictingSave();
    await controller.recoverConflict(operation.input.operationId, 'local');
    const lease = controller.capture(target);
    const edited = { ...state, text: 'Synthetic local branch edit' };
    await controller.write(lease, edited);
    expect(controller.read(lease)).toEqual(edited);
    expect(controller.getStatus()).toBe('local');
    await expect(
      controller.move(
        lease,
        controller.capture({ ...target, slot: { kind: 'pending', index: 0 } }),
      ),
    ).rejects.toThrow('LEAF_COMPOSER_LOCAL_MOVE_BLOCKED');
    const envelope = await cache.read<{
      operations: (typeof operation)[];
      recoveries: { candidates: LeafComposerRecord[]; cloud: LeafComposerRecord[] }[];
    }>('A', 'composer-v1');
    expect(envelope?.operations).toEqual([operation]);
    expect(envelope?.recoveries[0].candidates).toEqual([candidate]);
    expect(envelope?.recoveries[0].cloud).toEqual([cloud]);
    controller.lock();
    await controller.initialize(context('A'));
    expect(controller.read(controller.capture(target))).toEqual(edited);
    expect(fixture.save).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(localStorage)).not.toContain(edited.text);
  });

  test('a failed encrypted recovery write does not publish a cloud choice or retire the conflict', async () => {
    const { controller, operation, candidate } = await conflictingSave();
    const write = jest.spyOn(cache, 'write').mockRejectedValueOnce(new Error('QuotaExceededError'));
    await expect(controller.recoverConflict(operation.input.operationId, 'cloud')).rejects.toThrow(
      'QuotaExceededError',
    );
    write.mockRestore();
    expect(() => controller.capture(target)).toThrow('LEAF_COMPOSER_REVISION_CONFLICT');
    expect(
      (await cache.read<{ records: LeafComposerRecord[] }>('A', 'composer-v1'))?.records,
    ).toContainEqual(candidate);
  });

  test.each([
    [403, 'SESSION_INVALID'],
    [409, 'IDEMPOTENCY_CONFLICT'],
  ])(
    'HTTP %s %s during replay cannot use target-level conflict admission',
    async (status, code) => {
      await login();
      const operation = {
        kind: 'save',
        input: { ...target, state, expectedRevision: 0, operationId: crypto.randomUUID() },
      };
      await cache.write('A', 'composer-v1', {
        version: 1,
        records: [{ ...target, state, revision: 1 }],
        operations: [operation],
      });
      const fixture = serverFixture();
      fixture.save.mockRejectedValue(rejection(Number(status), String(code)));
      const controller = new LeafComposerController(cache, fixture.transport);
      await expect(controller.initialize(context('A'))).rejects.toThrow();
      expect(() => controller.capture(target)).toThrow();
      expect(controller.getConflicts()).toEqual([]);
    },
  );

  test('a conflicting move blocks every linked pending target while preserving both drafts and admitting an unrelated pane', async () => {
    await login();
    const destination = {
      ...target,
      slot: { kind: 'conversation' as const, id: crypto.randomUUID() },
    };
    const operation = {
      kind: 'move',
      input: {
        operationId: crypto.randomUUID(),
        from: { ...target, expectedRevision: 1 },
        to: { ...destination, expectedRevision: 0 },
      },
    };
    const records = [
      { ...target, state, revision: 1 },
      { ...destination, state: { ...state, text: 'Synthetic destination draft' }, revision: 0 },
    ];
    await cache.write('A', 'composer-v1', { version: 1, records, operations: [operation] });
    const fixture = serverFixture();
    fixture.transport.list = jest.fn(async () => [
      { ...records[0], revision: 2 },
      { ...records[1], revision: 1 },
    ]);
    fixture.transport.move = jest.fn(async () => {
      throw rejection();
    });
    const controller = new LeafComposerController(cache, fixture.transport);
    await controller.initialize(context('A'));
    expect(() => controller.capture(target)).toThrow('LEAF_COMPOSER_REVISION_CONFLICT');
    expect(() => controller.capture(destination)).toThrow('LEAF_COMPOSER_REVISION_CONFLICT');
    expect(
      controller.isCurrent(controller.capture({ ...target, slot: { kind: 'new', index: 1 } })),
    ).toBe(true);
    expect(await cache.read('A', 'composer-v1')).toEqual({
      version: 1,
      records,
      operations: [operation],
      revisionConflicts: [operation.input.operationId],
    });
  });

  test('rotated key preserves exact unreadable ciphertext before valid cloud recovery', async () => {
    await login();
    const original = {
      version: 1,
      records: [{ ...target, revision: 1, state }],
      operations: [
        {
          kind: 'save',
          input: { ...target, state, expectedRevision: 0, operationId: crypto.randomUUID() },
        },
      ],
    };
    const { storageKey, serialized: ciphertext } = await storeLegacyComposerSnapshot(
      'A',
      keyA,
      original,
    );
    await cache.unlock('A', keyB);
    const { transport } = serverFixture();
    const controller = new LeafComposerController(cache, transport);
    await controller.initialize(context('A'));
    expect(controller.getStatus()).toBe('cloud-confirmed');
    expect(transport.list).toHaveBeenCalledTimes(1);
    expect(transport.save).not.toHaveBeenCalled();
    expect(transport.move).not.toHaveBeenCalled();
    await expect(cache.hasPreserved('A', 'composer-v1')).resolves.toBe(true);
    const archiveKey = [...composerStorage.records.keys()].find((key) =>
      key.startsWith(`${storageKey}:preserved:`),
    );
    expect(JSON.parse(composerStorage.records.get(archiveKey!)!)).toEqual({
      storageKey,
      serialized: ciphertext,
    });
    expect(await cache.read('A', 'composer-v1')).toEqual({
      version: 1,
      records: [],
      operations: [],
    });
    // The retained bytes remain decryptable with the original key and original AES additional data.
    composerStorage.records.set(storageKey, ciphertext!);
    await cache.unlock('A', keyA);
    expect(await cache.read('A', 'composer-v1')).toEqual(original);
    await cache.unlock('B', keyB);
    await expect(cache.hasPreserved('A', 'composer-v1')).rejects.toThrow('LEAF_CACHE_LOCKED');
  });

  test('unreadable local cache is untouched when cloud explicitly rejects recovery', async () => {
    await login();
    const { storageKey, serialized: ciphertext } = await storeLegacyComposerSnapshot('A', keyA, {
      version: 1,
      records: [],
      operations: [],
    });
    await cache.unlock('A', keyB);
    const { transport } = serverFixture();
    transport.list = jest.fn(async () => {
      throw new AxiosError('Denied', 'ERR_BAD_REQUEST', undefined, undefined, {
        status: 403,
      } as never);
    });
    const controller = new LeafComposerController(cache, transport);
    await expect(controller.initialize(context('A'))).rejects.toThrow('Denied');
    expect(localStorage.getItem(storageKey)).toBe(ciphertext);
    expect([...composerStorage.records.keys()].some((key) => key.includes(':preserved:'))).toBe(
      false,
    );
  });

  test('failed preservation never replaces unreadable ciphertext', async () => {
    await login();
    const { storageKey, serialized: ciphertext } = await storeLegacyComposerSnapshot('A', keyA, {
      version: 1,
      records: [],
      operations: [],
    });
    await cache.unlock('A', keyB);
    const { transport } = serverFixture();
    jest.spyOn(cache, 'preserveUnreadable').mockImplementation(() => {
      throw new DOMException('private preservation detail', 'OperationError');
    });
    const controller = new LeafComposerController(cache, transport);
    const failureLog = jest.spyOn(console, 'error').mockImplementation(() => {});

    try {
      await expect(controller.initialize(context('A'))).rejects.toThrow(
        'private preservation detail',
      );
      expect(controller.getStatus()).toBe('failed');
      expect(localStorage.getItem(storageKey)).toBe(ciphertext);
      expect(failureLog).toHaveBeenCalledTimes(1);
      expect(failureLog.mock.calls[0]).toEqual([
        'LEAF_COMPOSER_FAILURE {"stage":"cache-preservation","kind":"exception","errorName":"OperationError","revisionConflict":false}',
      ]);
      expect(JSON.stringify(failureLog.mock.calls)).not.toContain('private preservation detail');
    } finally {
      failureLog.mockRestore();
    }
  });

  test('requires hydration and excludes ownerless legacy data', async () => {
    await login();
    localStorage.setItem('text_draftnew', 'unowned legacy text');
    const { transport } = serverFixture();
    const controller = new LeafComposerController(cache, transport);
    expect(() => controller.capture(target)).toThrow();
    await controller.initialize(context('A'));
    expect(controller.read(controller.capture(target)).text).toBe('');
    expect(localStorage.getItem('text_draftnew')).toBe('unowned legacy text');
  });
  test('encrypts complete state, separates B and restores A on transport-only outage', async () => {
    await login();
    const a = serverFixture();
    const controller = new LeafComposerController(cache, a.transport);
    await controller.initialize(context('A'));
    await controller.write(controller.capture(target), state);
    expect(controller.getStatus()).toBe('cloud-confirmed');
    expect(JSON.stringify(localStorage)).not.toContain(state.text);
    expect(JSON.stringify(localStorage)).not.toContain(state.files.pendingPastes.paste.text);
    controller.lock();
    await login('B');
    const b = new LeafComposerController(cache, serverFixture().transport);
    await b.initialize(context('B'));
    expect(b.read(b.capture(target)).text).toBe('');
    await b.write(b.capture(target), { ...state, text: 'Synthetic B text' });
    b.lock();
    await login();
    a.transport.list = jest.fn(async () => {
      throw new AxiosError('Synthetic transport outage');
    });
    await controller.initialize(context('A'));
    expect(controller.getStatus()).toBe('local');
    expect(controller.read(controller.capture(target))).toEqual(state);
  });
  test('retains operation identity for offline replay and never says cloud-confirmed before ACK', async () => {
    await login();
    const fixture = serverFixture();
    const controller = new LeafComposerController(cache, fixture.transport);
    await controller.initialize(context('A'));
    fixture.save.mockRejectedValueOnce(new AxiosError('Synthetic transport outage'));
    await expect(controller.write(controller.capture(target), state)).rejects.toThrow();
    const operationId = fixture.save.mock.calls[0][0].operationId;
    expect(controller.getStatus()).toBe('local');
    await controller.replay();
    expect(fixture.save.mock.calls[1][0].operationId).toBe(operationId);
    expect(controller.getStatus()).toBe('cloud-confirmed');
  });
  test('terminal clear retires a previously captured delayed autosave lease', async () => {
    await login();
    const fixture = serverFixture();
    const controller = new LeafComposerController(cache, fixture.transport);
    await controller.initialize(context('A'));
    const delayed = controller.capture(target);
    await controller.write(delayed, { text: '', files: { fileIds: [], pendingPastes: {} } }, true);
    await expect(controller.write(delayed, state)).rejects.toThrow('LEAF_COMPOSER_RETIRED');
    expect(controller.read(controller.capture(target)).text).toBe('');
    expect(fixture.save).toHaveBeenCalledTimes(1);
  });
  test('separate tabs can save the same room and composer without revision conflicts', async () => {
    await login();
    const fixture = serverFixture();
    const first = new LeafComposerController(cache, fixture.transport);
    const second = new LeafComposerController(cache, fixture.transport);
    await first.initialize({ ...context('A'), composerTabId: 'tab-one' });
    await second.initialize({ ...context('A'), composerTabId: 'tab-two' });
    const firstTarget = { ...target, clientId: 'tab-one' };
    const secondTarget = { ...target, clientId: 'tab-two' };
    expect(composerTargetKey(first.capture(target).target)).not.toBe(
      composerTargetKey(second.capture(target).target),
    );
    await first.write(first.capture(target), { ...state, text: 'Draft from first tab' });
    await second.write(second.capture(target), { ...state, text: 'Draft from second tab' });
    expect(fixture.save).toHaveBeenCalledTimes(2);
    expect(fixture.save.mock.calls.map(([input]) => input.clientId).sort()).toEqual([
      firstTarget.clientId,
      secondTarget.clientId,
    ]);
    expect(first.read(first.capture(target)).text).toBe('Draft from first tab');
    expect(second.read(second.capture(target)).text).toBe('Draft from second tab');
    expect(
      composerTargetKey({ ...firstTarget, room: { type: 'single', groupIds: ['2'] } }),
    ).not.toBe(composerTargetKey(firstTarget));
  });
  test('legacy shared outbox saves are isolated per tab before replay', async () => {
    await login();
    const candidate: LeafComposerRecord = { ...target, revision: 1, state };
    const legacyOperation = {
      kind: 'save' as const,
      input: { ...target, state, expectedRevision: 0, operationId: crypto.randomUUID() },
    };
    await cache.write('A', 'composer-v1', {
      version: 1,
      records: [candidate],
      operations: [legacyOperation],
      revisionConflicts: [legacyOperation.input.operationId],
    });
    const fixture = serverFixture();
    fixture.transport.list = jest.fn(async () => [{ ...candidate, revision: 2 }]);
    const first = new LeafComposerController(cache, fixture.transport);
    const second = new LeafComposerController(cache, fixture.transport);

    await first.initialize({ ...context('A'), composerTabId: 'tab-one' });
    await second.initialize({ ...context('A'), composerTabId: 'tab-two' });

    expect(fixture.save.mock.calls.map(([input]) => input.clientId)).toEqual([
      'tab-one',
      'tab-two',
    ]);
    expect(fixture.save.mock.calls.every(([input]) => input.expectedRevision === 0)).toBe(true);
    expect(first.getStatus()).toBe('cloud-confirmed');
    expect(second.getStatus()).toBe('cloud-confirmed');
    expect(first.read(first.capture(target))).toEqual(state);
    expect(second.read(second.capture(target))).toEqual(state);
    for (const [tabId, controller] of [
      ['tab-one', first],
      ['tab-two', second],
    ] as const) {
      const migrated = await cache.read<{
        operations: { input: { clientId?: string; state: LeafComposerState } }[];
        revisionConflicts?: string[];
      }>('A', `composer-v1:${tabId}`);
      expect(migrated?.operations).toEqual([]);
      expect(migrated?.revisionConflicts).toBeUndefined();
      expect(controller.getConflicts()).toEqual([]);
    }
  });
  test('a tab-scoped composer starts from the existing shared draft without reusing its revision', async () => {
    await login();
    const fixture = serverFixture();
    const shared: LeafComposerRecord = {
      ...target,
      revision: 7,
      state: { text: 'Existing shared draft', files: { fileIds: [], pendingPastes: {} } },
    };
    fixture.transport.list = jest.fn(async () => [shared]);
    const controller = new LeafComposerController(cache, fixture.transport);
    await controller.initialize({ ...context('A'), composerTabId: 'tab-one' });
    expect(controller.read(controller.capture(target)).text).toBe('Existing shared draft');
    await controller.write(controller.capture(target), {
      text: 'Updated in this tab',
      files: { fileIds: [], pendingPastes: {} },
    });
    expect(fixture.save.mock.calls[0][0]).toMatchObject({
      clientId: 'tab-one',
      expectedRevision: 0,
    });
    expect(controller.read(controller.capture(target)).text).toBe('Updated in this tab');
  });
  test('automatic local recovery advances the isolated tab draft from the observed cloud revision', async () => {
    await login();
    const scoped = { ...target, clientId: 'tab-one' };
    const candidate: LeafComposerRecord = { ...scoped, revision: 1, state };
    const operation = {
      kind: 'save' as const,
      input: { ...scoped, state, expectedRevision: 0, operationId: crypto.randomUUID() },
    };
    const cloud: LeafComposerRecord = {
      ...scoped,
      revision: 2,
      state: { ...state, text: 'Concurrent saved version' },
    };
    await cache.write('A', 'composer-v1:tab-one', {
      version: 1,
      records: [candidate],
      operations: [operation],
    });
    const fixture = serverFixture();
    fixture.transport.list = jest.fn(async () => [cloud]);
    fixture.save.mockRejectedValueOnce(rejection());
    const controller = new LeafComposerController(cache, fixture.transport);
    await controller.initialize({ ...context('A'), composerTabId: 'tab-one' });
    expect(controller.getStatus()).toBe('conflict');

    await controller.recoverConflict(operation.input.operationId, 'local');

    expect(fixture.save).toHaveBeenCalledTimes(2);
    expect(fixture.save.mock.calls[1][0]).toMatchObject({
      clientId: 'tab-one',
      expectedRevision: 2,
      state,
    });
    expect(controller.read(controller.capture(target))).toEqual(state);
    expect(controller.getStatus()).toBe('cloud-confirmed');
    expect(controller.getConflicts()).toEqual([]);
  });
  test('old deferred A acknowledgement cannot publish into B or a later A lifetime', async () => {
    await login();
    const fixture = serverFixture();
    const controller = new LeafComposerController(cache, fixture.transport);
    await controller.initialize(context('A'));
    const pending = deferred<Awaited<ReturnType<ComposerTransport['save']>>>();
    fixture.save.mockImplementationOnce(() => pending.promise);
    const write = controller.write(controller.capture(target), state);
    while (fixture.save.mock.calls.length === 0)
      await new Promise((resolve) => setTimeout(resolve, 1));
    const input = fixture.save.mock.calls[0][0];
    lockActiveLeafSession();
    controller.lock();
    await login('B');
    await controller.initialize(context('B'));
    controller.lock();
    await login();
    await controller.initialize(context('A'));
    const status = controller.getStatus();
    pending.resolve({
      operationId: input.operationId,
      records: [{ ...canonicalComposerTarget(input), revision: 1, state }],
    });
    await expect(write).rejects.toThrow('LEAF_COMPOSER_RETIRED');
    expect(controller.getStatus()).toBe(status);
  });
  test('failed move keeps source available, with strict revision conflict state', async () => {
    await login();
    const fixture = serverFixture();
    const controller = new LeafComposerController(cache, fixture.transport);
    await controller.initialize(context('A'));
    await controller.write(controller.capture(target), state);
    fixture.transport.move = jest.fn(async () => {
      throw new AxiosError('Synthetic conflict', undefined, undefined, undefined, {
        status: 409,
      } as never);
    });
    await expect(
      controller.move(
        controller.capture(target),
        controller.capture({ ...target, slot: { kind: 'pending', index: 0 } }),
      ),
    ).rejects.toThrow();
    expect(controller.getStatus()).toBe('conflict');
    expect(controller.read(controller.capture(target))).toEqual(state);
  });
  test('real AES hydration interrupted by ordinary context key rotation retries in the same authenticated lifetime', async () => {
    await login();
    const fixture = serverFixture();
    const controller = new LeafComposerController(cache, fixture.transport);
    const gate = deferred<void>();
    const encrypt = webcrypto.subtle.encrypt.bind(webcrypto.subtle);
    let entered = false;
    const spy = jest.spyOn(webcrypto.subtle, 'encrypt').mockImplementationOnce(async (...args) => {
      entered = true;
      await gate.promise;
      return encrypt(...args);
    });
    try {
      const initializing = controller.initialize(context('A'));
      while (!entered) await new Promise((resolve) => setTimeout(resolve, 1));
      await cache.unlock('A', keyA);
      controller.updateContext(context('A'));
      gate.resolve();
      await initializing;
      expect(controller.getStatus()).toBe('cloud-confirmed');
      expect(await cache.read('A', 'composer-v1')).toEqual({
        version: 1,
        records: [],
        operations: [],
      });
    } finally {
      gate.resolve();
      spy.mockRestore();
    }
  });
  test('a lock during delayed real AES hydration cannot use the benign-rotation retry', async () => {
    await login();
    const fixture = serverFixture();
    const controller = new LeafComposerController(cache, fixture.transport);
    const gate = deferred<void>();
    const encrypt = webcrypto.subtle.encrypt.bind(webcrypto.subtle);
    let entered = false;
    const spy = jest.spyOn(webcrypto.subtle, 'encrypt').mockImplementationOnce(async (...args) => {
      entered = true;
      await gate.promise;
      return encrypt(...args);
    });
    try {
      const initializing = controller.initialize(context('A'));
      while (!entered) await new Promise((resolve) => setTimeout(resolve, 1));
      lockActiveLeafSession();
      cache.lock();
      gate.resolve();
      await expect(initializing).rejects.toThrow('LEAF_CACHE_LOCKED');
      expect(() => controller.capture(target)).toThrow('LEAF_COMPOSER_RETIRED');
      expect(fixture.save).not.toHaveBeenCalled();
      expect(localStorage.getItem('leaf:v1:A:composer-v1')).toBeNull();
    } finally {
      gate.resolve();
      spy.mockRestore();
    }
  });
});

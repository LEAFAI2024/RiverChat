/** @jest-environment node */
import { webcrypto, randomUUID } from 'node:crypto';
import type { LeafContext, LeafDraft } from 'librechat-data-provider';
import { LeafCache, LeafOutbox } from './cache';

class MemoryStorage {
  private entries = new Map<string, string>();
  get length(): number {
    return this.entries.size;
  }

  getItem(key: string): string | null {
    return this.entries.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.entries.set(key, value);
  }

  removeItem(key: string): void {
    this.entries.delete(key);
  }

  key(index: number): string | null {
    return [...this.entries.keys()][index] ?? null;
  }

  serialized(): string {
    return JSON.stringify([...this.entries]);
  }
}
const keyA = Buffer.from(webcrypto.getRandomValues(new Uint8Array(32))).toString('base64');
const keyB = Buffer.from(webcrypto.getRandomValues(new Uint8Array(32))).toString('base64');
function draft(): LeafDraft {
  return {
    id: randomUUID(),
    room: { type: 'single', groupIds: ['1'] },
    text: 'Private user A draft',
    updatedAt: '2026-09-28T00:00:00Z',
  };
}

describe('real browser encryption and account-bound immutable outbox', () => {
  let storage: MemoryStorage;
  let cache: LeafCache;
  beforeEach(() => {
    storage = new MemoryStorage();
    cache = new LeafCache(storage, webcrypto as Crypto);
  });
  test('persists ciphertext without raw key, context unlocks only memory', async () => {
    const context: LeafContext = {
      accountId: 'A',
      cacheKey: keyA,
      groups: [],
      room: null,
      cacheMaxAgeMs: 72 * 3600000,
      sessionExpiresAt: '2026-10-05T00:00:00Z',
      servedAt: '2026-09-28T00:00:00Z',
    };
    const snapshot = await cache.saveContext(context);
    expect('cacheKey' in snapshot).toBe(false);
    expect(storage.serialized()).not.toContain(keyA);
    expect(storage.serialized()).not.toContain('cacheKey');
    expect(await cache.read('A', 'context')).toEqual(snapshot);
    cache.lock();
    await expect(cache.read('A', 'context')).rejects.toThrow('LEAF_CACHE_LOCKED');
  });
  test('B cannot access A, A relogin restores pending data with server-derived key', async () => {
    await cache.unlock('A', keyA);
    const outbox = new LeafOutbox(cache);
    const pending = await outbox.enqueue('A', draft());
    cache.lock();
    await cache.unlock('B', keyB);
    await expect(outbox.pending('A')).rejects.toThrow('LEAF_CACHE_LOCKED');
    expect(await outbox.pending('B')).toEqual([]);
    cache.lock();
    await cache.unlock('A', keyA);
    expect(await outbox.pending('A')).toEqual([pending]);
    expect(storage.serialized()).not.toContain('Private user A draft');
  });
  test('AES additional data prevents copying ciphertext into B namespace', async () => {
    await cache.unlock('A', keyA);
    await cache.write('A', 'context', { private: 'A-data' });
    const ciphertext = JSON.parse(storage.getItem('leaf:v1:A:context')!);
    ciphertext.accountId = 'B';
    storage.setItem('leaf:v1:B:context', JSON.stringify(ciphertext));
    await cache.unlock('B', keyA);
    await expect(cache.read('B', 'context')).rejects.toThrow();
  });
  test('lock during async crypto cannot remount or write A working data', async () => {
    const unlocking = cache.unlock('A', keyA);
    cache.lock();
    await expect(unlocking).rejects.toThrow('LEAF_CACHE_LOCKED');
    await cache.unlock('A', keyA);
    const writing = cache.write('A', 'pending', { text: 'must not persist after logout' });
    cache.lock();
    await expect(writing).rejects.toThrow('LEAF_CACHE_LOCKED');
    expect(storage.length).toBe(0);
  });
  test('large encrypted contexts do not overflow string conversion', async () => {
    await cache.unlock('A', keyA);
    const value = { text: 'x'.repeat(256000) };
    await cache.write('A', 'large', value);
    expect(await cache.read('A', 'large')).toEqual(value);
  });
  test('failed upload retains immutable exact draft for idempotent retry', async () => {
    await cache.unlock('A', keyA);
    const outbox = new LeafOutbox(cache);
    const queued = await outbox.enqueue('A', draft());
    const send = jest.fn(async () => {
      throw new Error('network failed');
    });
    await expect(outbox.upload('A', send)).rejects.toThrow('network failed');
    expect(await outbox.pending('A')).toEqual([queued]);
    const uploaded: LeafDraft[] = [];
    expect(
      await outbox.upload('A', async (value) => {
        uploaded.push(value);
        return value;
      }),
    ).toBe(1);
    expect(uploaded).toEqual([queued.draft]);
    expect(await outbox.pending('A')).toEqual([]);
  });
  test('same id cannot be edited and wrong acknowledgement preserves pending', async () => {
    await cache.unlock('A', keyA);
    const outbox = new LeafOutbox(cache);
    const value = draft();
    await outbox.enqueue('A', value);
    await expect(outbox.enqueue('A', { ...value, text: 'changed' })).rejects.toThrow(
      'LEAF_DRAFT_ID_REUSE',
    );
    await expect(
      outbox.upload('A', async (entry) => ({ ...entry, text: 'changed' })),
    ).rejects.toThrow('LEAF_DRAFT_ACK_MISMATCH');
    expect((await outbox.pending('A')).length).toBe(1);
  });
  test('logout during upload preserves ciphertext for relogin retry', async () => {
    await cache.unlock('A', keyA);
    const outbox = new LeafOutbox(cache);
    await outbox.enqueue('A', draft());
    await expect(
      outbox.upload('A', async (entry) => {
        cache.lock();
        return entry;
      }),
    ).rejects.toThrow('LEAF_CACHE_LOCKED');
    await cache.unlock('A', keyA);
    expect((await outbox.pending('A')).length).toBe(1);
  });
  test('a late acknowledgement cannot delete the draft after the same account signs in again', async () => {
    await cache.unlock('A', keyA);
    const outbox = new LeafOutbox(cache);
    const queued = await outbox.enqueue('A', draft());
    await expect(
      outbox.upload('A', async (entry) => {
        cache.lock();
        await cache.unlock('A', keyA);
        return entry;
      }),
    ).rejects.toThrow('LEAF_CACHE_LOCKED');
    expect(await outbox.pending('A')).toEqual([queued]);
    expect(
      await outbox.upload('A', async (entry) => {
        expect(entry).toEqual(queued.draft);
        return entry;
      }),
    ).toBe(1);
    expect(await outbox.pending('A')).toEqual([]);
  });
  test('an ordinary same-account key refresh does not retire a pending acknowledgement', async () => {
    await cache.unlock('A', keyA);
    const outbox = new LeafOutbox(cache);
    await outbox.enqueue('A', draft());
    expect(
      await outbox.upload('A', async (entry) => {
        await cache.unlock('A', keyA);
        return entry;
      }),
    ).toBe(1);
    expect(await outbox.pending('A')).toEqual([]);
  });
  test('retired upload does not send later drafts after a new login', async () => {
    await cache.unlock('A', keyA);
    const outbox = new LeafOutbox(cache);
    const first = await outbox.enqueue('A', draft());
    const second = await outbox.enqueue('A', {
      ...draft(),
      updatedAt: '2026-09-28T00:00:01Z',
    });
    const send = jest.fn(async (entry: LeafDraft) => {
      cache.lock();
      await cache.unlock('A', keyA);
      return entry;
    });
    await expect(outbox.upload('A', send)).rejects.toThrow('LEAF_CACHE_LOCKED');
    expect(send).toHaveBeenCalledTimes(1);
    expect(await outbox.pending('A')).toEqual([first, second]);
  });
});

import type { LeafContext, LeafDraft } from 'librechat-data-provider';
import { lockRefresh } from './lifecycle';

export type CachedLeafContext = Omit<LeafContext, 'cacheKey'> & { composerTabId?: string };
export interface PendingDraft {
  requestId: string;
  draft: LeafDraft;
}
interface CipherRecord {
  version: 1;
  accountId: string;
  iv: string;
  ciphertext: string;
}
type CacheStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;

export interface ComposerRecordStorage {
  read(key: string): Promise<string | null>;
  write(key: string, value: string): Promise<void>;
  writeIfCurrent(key: string, expected: string | null, value: string): Promise<boolean>;
}

class StorageComposerRecordStorage implements ComposerRecordStorage {
  constructor(private readonly storage: () => CacheStorage) {}

  async read(key: string): Promise<string | null> {
    return this.storage().getItem(key);
  }

  async write(key: string, value: string): Promise<void> {
    this.storage().setItem(key, value);
  }

  async writeIfCurrent(key: string, expected: string | null, value: string): Promise<boolean> {
    const storage = this.storage();
    if (storage.getItem(key) !== expected) return false;
    storage.setItem(key, value);
    return true;
  }
}

class IndexedDbComposerRecordStorage implements ComposerRecordStorage {
  private database: Promise<IDBDatabase> | null = null;

  private open(): Promise<IDBDatabase> {
    if (this.database) return this.database;
    if (typeof indexedDB === 'undefined')
      return Promise.reject(new Error('LEAF_COMPOSER_STORAGE_UNAVAILABLE'));

    const opening = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('leaf-encrypted-composer-v1', 1);
      let settled = false;
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains('records'))
          request.result.createObjectStore('records');
      };
      request.onsuccess = () => {
        const database = request.result;
        if (settled) {
          database.close();
          return;
        }
        settled = true;
        database.onversionchange = () => {
          database.close();
          this.database = null;
        };
        resolve(database);
      };
      request.onerror = () => {
        if (settled) return;
        settled = true;
        reject(request.error ?? new Error('LEAF_COMPOSER_STORAGE_FAILED'));
      };
      request.onblocked = () => {
        if (settled) return;
        settled = true;
        reject(new Error('LEAF_COMPOSER_STORAGE_BLOCKED'));
      };
    });
    this.database = opening.catch((error: unknown) => {
      this.database = null;
      throw error;
    });
    return this.database;
  }

  async read(key: string): Promise<string | null> {
    const database = await this.open();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction('records', 'readonly');
      const records = transaction.objectStore('records');
      const valueRequest = records.get(key);
      const keyRequest = records.getKey(key);
      let value: unknown;
      let exists = false;
      valueRequest.onsuccess = () => {
        value = valueRequest.result;
      };
      keyRequest.onsuccess = () => {
        exists = keyRequest.result !== undefined;
      };
      transaction.oncomplete = () => {
        if (!exists) {
          resolve(null);
        } else if (typeof value !== 'string') {
          reject(new Error('LEAF_COMPOSER_STORAGE_INVALID'));
        } else {
          resolve(value);
        }
      };
      transaction.onabort = () =>
        reject(
          transaction.error ??
            valueRequest.error ??
            keyRequest.error ??
            new Error('LEAF_COMPOSER_STORAGE_FAILED'),
        );
      transaction.onerror = () =>
        reject(
          transaction.error ??
            valueRequest.error ??
            keyRequest.error ??
            new Error('LEAF_COMPOSER_STORAGE_FAILED'),
        );
    });
  }

  async write(key: string, value: string): Promise<void> {
    const database = await this.open();
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction('records', 'readwrite');
      transaction.objectStore('records').put(value, key);
      transaction.oncomplete = () => resolve();
      transaction.onabort = () =>
        reject(transaction.error ?? new Error('LEAF_COMPOSER_STORAGE_FAILED'));
      transaction.onerror = () =>
        reject(transaction.error ?? new Error('LEAF_COMPOSER_STORAGE_FAILED'));
    });
  }

  async writeIfCurrent(key: string, expected: string | null, value: string): Promise<boolean> {
    const database = await this.open();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction('records', 'readwrite');
      const records = transaction.objectStore('records');
      const valueRequest = records.get(key);
      const keyRequest = records.getKey(key);
      let valueReady = false;
      let keyReady = false;
      let currentValue: unknown;
      let currentExists = false;
      let matched = false;
      let invalid = false;
      let checked = false;
      const compareAndWrite = () => {
        if (checked || !valueReady || !keyReady) return;
        checked = true;
        if (currentExists && typeof currentValue !== 'string') {
          invalid = true;
          return;
        }
        matched = (currentExists ? currentValue : null) === expected;
        if (matched) records.put(value, key);
      };
      valueRequest.onsuccess = () => {
        currentValue = valueRequest.result;
        valueReady = true;
        compareAndWrite();
      };
      keyRequest.onsuccess = () => {
        currentExists = keyRequest.result !== undefined;
        keyReady = true;
        compareAndWrite();
      };
      transaction.oncomplete = () => {
        if (invalid) reject(new Error('LEAF_COMPOSER_STORAGE_INVALID'));
        else resolve(matched);
      };
      transaction.onabort = () =>
        reject(
          transaction.error ??
            valueRequest.error ??
            keyRequest.error ??
            new Error('LEAF_COMPOSER_STORAGE_FAILED'),
        );
      transaction.onerror = () =>
        reject(
          transaction.error ??
            valueRequest.error ??
            keyRequest.error ??
            new Error('LEAF_COMPOSER_STORAGE_FAILED'),
        );
    });
  }
}

const isComposerCacheName = (name: string) =>
  name === 'composer-v1' || name.startsWith('composer-v1:');

function encode(bytes: Uint8Array): string {
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 8192)
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 8192)));
  return btoa(chunks.join(''));
}
function decode(value: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
}

/** Ciphertext survives logout. Its nonextractable key and current-account binding do not. */
export class LeafCache {
  private accountId: string | null = null;
  private key: CryptoKey | null = null;
  private epoch = 0;
  private bindingGeneration = 0;
  private indexedDbComposerStorage: ComposerRecordStorage | null = null;
  private storageComposerFallback: ComposerRecordStorage | null = null;
  private readonly legacyComposerSnapshots = new Map<string, string | null>();
  private readonly composerRecordSnapshots = new Map<string, string | null>();
  constructor(
    private readonly storage?: CacheStorage,
    private readonly webCrypto?: Crypto,
    private readonly composerStorage?: ComposerRecordStorage,
  ) {}

  private get crypto(): Crypto {
    return this.webCrypto ?? globalThis.crypto;
  }

  private get store(): CacheStorage {
    return this.storage ?? globalThis.localStorage;
  }

  private get composerRecords(): ComposerRecordStorage {
    if (this.composerStorage) return this.composerStorage;
    if (typeof indexedDB !== 'undefined') {
      this.indexedDbComposerStorage ??= new IndexedDbComposerRecordStorage();
      return this.indexedDbComposerStorage;
    }
    // Non-browser environments and older test DOMs retain the existing storage contract.
    // Browsers with IndexedDB always use it, so a full localStorage cannot block composer startup.
    this.storageComposerFallback ??= new StorageComposerRecordStorage(() => this.store);
    return this.storageComposerFallback;
  }

  private get composerRecordsShareLegacyStorage(): boolean {
    return !this.composerStorage && typeof indexedDB === 'undefined';
  }

  private removeLegacyRecord(storageKey: string, expected: string | null): boolean {
    if (this.composerRecordsShareLegacyStorage) return true;
    try {
      if (this.store.getItem(storageKey) !== expected) return false;
      if (expected === null) return true;
      this.store.removeItem(storageKey);
      return true;
    } catch {
      throw new Error('LEAF_COMPOSER_STORAGE_FAILED');
    }
  }

  private prefix(accountId: string): string {
    return `leaf:v1:${encodeURIComponent(accountId)}:`;
  }

  private token(accountId: string): { key: CryptoKey; epoch: number; bindingGeneration: number } {
    if (this.accountId !== accountId || !this.key) throw new Error('LEAF_CACHE_LOCKED');
    return { key: this.key, epoch: this.epoch, bindingGeneration: this.bindingGeneration };
  }

  private check(accountId: string, epoch: number): void {
    if (this.accountId !== accountId || !this.key || this.epoch !== epoch)
      throw new Error('LEAF_CACHE_LOCKED');
  }

  async unlock(accountId: string, rawKey: string): Promise<void> {
    if (!accountId) throw new Error('LEAF_ACCOUNT_REQUIRED');
    // A context refresh replaces the key handle within the admitted account. Keep
    // its observed ciphertext versions so pending saves still compare atomically.
    if (this.accountId === accountId) this.retireKey();
    else this.lock();
    const epoch = this.epoch;
    const bytes = decode(rawKey);
    if (bytes.length !== 32) throw new Error('LEAF_CACHE_KEY_INVALID');
    const key = await this.crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, [
      'encrypt',
      'decrypt',
    ]);
    bytes.fill(0);
    if (this.epoch !== epoch) throw new Error('LEAF_CACHE_LOCKED');
    this.accountId = accountId;
    this.key = key;
  }

  private retireKey(): void {
    this.epoch += 1;
    this.key = null;
    this.accountId = null;
  }

  lock(): void {
    this.bindingGeneration += 1;
    this.retireKey();
    this.legacyComposerSnapshots.clear();
    this.composerRecordSnapshots.clear();
  }

  get generation(): number {
    return this.epoch;
  }

  get binding(): number {
    return this.bindingGeneration;
  }

  get activeAccountId(): string | null {
    return this.accountId;
  }

  isUnlocked(accountId: string): boolean {
    return this.accountId === accountId && this.key !== null;
  }

  async write<T>(accountId: string, name: string, value: T): Promise<void> {
    const token = this.token(accountId);
    const storageKey = `${this.prefix(accountId)}${name}`;
    const iv = this.crypto.getRandomValues(new Uint8Array(12));
    const plaintext = new TextEncoder().encode(JSON.stringify(value));
    const ciphertext = await this.crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(storageKey) },
      token.key,
      plaintext,
    );
    plaintext.fill(0);
    this.check(accountId, token.epoch);
    const record: CipherRecord = {
      version: 1,
      accountId,
      iv: encode(iv),
      ciphertext: encode(new Uint8Array(ciphertext)),
    };
    const serialized = JSON.stringify(record);
    if (isComposerCacheName(name)) {
      const legacyRecord = this.store.getItem(storageKey);
      const expectedLegacy = this.legacyComposerSnapshots.get(storageKey);
      if (
        (expectedLegacy === undefined && legacyRecord !== null) ||
        (expectedLegacy !== undefined && legacyRecord !== expectedLegacy)
      ) {
        throw new Error('LEAF_COMPOSER_STORAGE_CONFLICT');
      }
      let expectedRecord = this.composerRecordSnapshots.get(storageKey);
      if (expectedRecord === undefined) {
        expectedRecord = await this.composerRecords.read(storageKey);
        this.check(accountId, token.epoch);
        if (expectedRecord !== null) throw new Error('LEAF_COMPOSER_STORAGE_CONFLICT');
      }
      if (!(await this.composerRecords.writeIfCurrent(storageKey, expectedRecord, serialized)))
        throw new Error('LEAF_COMPOSER_STORAGE_CONFLICT');
      // The CAS has committed even if a same-account key rotation interrupts its acknowledgement.
      if (this.bindingGeneration === token.bindingGeneration) {
        this.composerRecordSnapshots.set(storageKey, serialized);
        this.legacyComposerSnapshots.set(
          storageKey,
          this.composerRecordsShareLegacyStorage ? serialized : legacyRecord,
        );
      }
      this.check(accountId, token.epoch);
      if (!this.removeLegacyRecord(storageKey, legacyRecord))
        throw new Error('LEAF_COMPOSER_STORAGE_CONFLICT');
      this.legacyComposerSnapshots.set(
        storageKey,
        this.composerRecordsShareLegacyStorage ? serialized : null,
      );
    } else {
      this.store.setItem(storageKey, serialized);
    }
  }

  async read<T>(accountId: string, name: string): Promise<T | null> {
    const token = this.token(accountId);
    const storageKey = `${this.prefix(accountId)}${name}`;
    const composer = isComposerCacheName(name);
    for (let attempt = 0; attempt < 3; attempt++) {
      const composerRecord = composer ? await this.composerRecords.read(storageKey) : null;
      this.check(accountId, token.epoch);
      if (composerRecord !== null && typeof composerRecord !== 'string')
        throw new Error('LEAF_COMPOSER_STORAGE_INVALID');
      const legacyRecord = composer ? this.store.getItem(storageKey) : null;
      const previousRecord = this.composerRecordSnapshots.get(storageKey);
      const previousLegacy = this.legacyComposerSnapshots.get(storageKey);
      let useLegacyRecord = false;
      let removeStaleLegacy = false;
      if (composer && legacyRecord !== null && legacyRecord !== composerRecord) {
        if (composerRecord === null) {
          useLegacyRecord = true;
        } else {
          const legacyChanged = previousLegacy !== undefined && legacyRecord !== previousLegacy;
          const recordChanged = previousRecord !== undefined && composerRecord !== previousRecord;
          if (legacyChanged && !recordChanged) useLegacyRecord = true;
          else if (!legacyChanged && recordChanged) removeStaleLegacy = true;
          else throw new Error('LEAF_COMPOSER_STORAGE_CONFLICT');
        }
      }
      let serialized = this.store.getItem(storageKey);
      if (composer) serialized = composerRecord ?? legacyRecord;
      if (useLegacyRecord) serialized = legacyRecord;
      if (serialized === null) {
        if (composer) {
          if (
            (await this.composerRecords.read(storageKey)) !== composerRecord ||
            this.store.getItem(storageKey) !== legacyRecord
          )
            continue;
          this.composerRecordSnapshots.set(storageKey, composerRecord);
          this.legacyComposerSnapshots.set(storageKey, legacyRecord);
        }
        return null;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(serialized) as unknown;
      } catch {
        throw new Error('LEAF_CACHE_INVALID');
      }
      if (typeof parsed !== 'object' || parsed === null) throw new Error('LEAF_CACHE_INVALID');
      const record = parsed as CipherRecord;
      if (
        record.version !== 1 ||
        record.accountId !== accountId ||
        typeof record.iv !== 'string' ||
        typeof record.ciphertext !== 'string'
      ) {
        throw new Error('LEAF_CACHE_INVALID');
      }
      const plaintext = await this.crypto.subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: decode(record.iv),
          additionalData: new TextEncoder().encode(storageKey),
        },
        token.key,
        decode(record.ciphertext),
      );
      this.check(accountId, token.epoch);
      let value: T;
      try {
        value = JSON.parse(new TextDecoder().decode(plaintext)) as T;
      } catch {
        throw new Error('LEAF_CACHE_INVALID');
      }
      if (composer) {
        if (useLegacyRecord) {
          if (!(await this.composerRecords.writeIfCurrent(storageKey, composerRecord, serialized)))
            continue;
          if (this.bindingGeneration === token.bindingGeneration) {
            this.composerRecordSnapshots.set(storageKey, serialized);
            this.legacyComposerSnapshots.set(storageKey, legacyRecord);
          }
          this.check(accountId, token.epoch);
          if (!this.removeLegacyRecord(storageKey, legacyRecord)) continue;
          this.legacyComposerSnapshots.set(storageKey, null);
        } else if (removeStaleLegacy) {
          if (
            (await this.composerRecords.read(storageKey)) !== composerRecord ||
            this.store.getItem(storageKey) !== legacyRecord ||
            !this.removeLegacyRecord(storageKey, legacyRecord)
          )
            continue;
          this.composerRecordSnapshots.set(storageKey, composerRecord);
          this.legacyComposerSnapshots.set(storageKey, null);
        } else {
          if (
            (await this.composerRecords.read(storageKey)) !== composerRecord ||
            this.store.getItem(storageKey) !== legacyRecord
          )
            continue;
          this.composerRecordSnapshots.set(storageKey, composerRecord);
          this.legacyComposerSnapshots.set(storageKey, legacyRecord);
        }
      }
      return value;
    }
    throw new Error('LEAF_COMPOSER_STORAGE_CONFLICT');
  }

  async saveContext(context: LeafContext): Promise<CachedLeafContext> {
    const { cacheKey, ...snapshot } = context;
    await this.unlock(context.accountId, cacheKey);
    await this.write(context.accountId, 'context', snapshot);
    return snapshot;
  }

  names(accountId: string, start: string): string[] {
    this.token(accountId);
    const prefix = this.prefix(accountId);
    const names: string[] = [];
    for (let index = 0; index < this.store.length; index++) {
      const name = this.store.key(index);
      if (name?.startsWith(`${prefix}${start}`)) names.push(name.slice(prefix.length));
    }
    return names;
  }

  remove(accountId: string, name: string): void {
    this.token(accountId);
    this.store.removeItem(`${this.prefix(accountId)}${name}`);
  }

  /** Keep the original ciphertext and AES additional-data key before replacing an unreadable cache. */
  async preserveUnreadable(accountId: string, name: string): Promise<void> {
    const token = this.token(accountId);
    const storageKey = `${this.prefix(accountId)}${name}`;
    const composer = isComposerCacheName(name);
    const originalRecord = composer ? await this.composerRecords.read(storageKey) : null;
    const serialized = originalRecord ?? this.store.getItem(storageKey);
    this.check(accountId, token.epoch);
    if (serialized === null) throw new Error('LEAF_CACHE_PRESERVATION_FAILED');
    const archiveKey = `${storageKey}:preserved:${this.crypto.randomUUID()}`;
    const archive = JSON.stringify({ storageKey, serialized });
    if (composer) {
      await this.composerRecords.write(archiveKey, archive);
      this.check(accountId, token.epoch);
      if ((await this.composerRecords.read(archiveKey)) !== archive)
        throw new Error('LEAF_CACHE_PRESERVATION_FAILED');
      this.check(accountId, token.epoch);
      await this.composerRecords.write(`${storageKey}:preserved`, 'true');
      this.check(accountId, token.epoch);
      if ((await this.composerRecords.read(`${storageKey}:preserved`)) !== 'true')
        throw new Error('LEAF_CACHE_PRESERVATION_FAILED');
      this.check(accountId, token.epoch);
      const legacyRecord = this.store.getItem(storageKey);
      if (legacyRecord !== null && !this.removeLegacyRecord(storageKey, serialized))
        throw new Error('LEAF_COMPOSER_STORAGE_CONFLICT');
      this.legacyComposerSnapshots.set(
        storageKey,
        this.composerRecordsShareLegacyStorage ? serialized : null,
      );
      if ((await this.composerRecords.read(storageKey)) !== originalRecord)
        throw new Error('LEAF_COMPOSER_STORAGE_CONFLICT');
      this.composerRecordSnapshots.set(storageKey, originalRecord);
      this.check(accountId, token.epoch);
    } else {
      this.store.setItem(archiveKey, archive);
      if (this.store.getItem(archiveKey) !== archive)
        throw new Error('LEAF_CACHE_PRESERVATION_FAILED');
      this.store.setItem(`${storageKey}:preserved`, 'true');
    }
  }

  async hasPreserved(accountId: string, name: string): Promise<boolean> {
    const token = this.token(accountId);
    const storageKey = `${this.prefix(accountId)}${name}`;
    if (isComposerCacheName(name)) {
      const marker = await this.composerRecords.read(`${storageKey}:preserved`);
      this.check(accountId, token.epoch);
      return marker === 'true' || this.store.getItem(`${storageKey}:preserved`) === 'true';
    }
    return this.store.getItem(`${storageKey}:preserved`) === 'true';
  }
}

export class LeafOutbox {
  constructor(private readonly cache: LeafCache) {}
  async enqueue(accountId: string, draft: PendingDraft['draft']): Promise<PendingDraft> {
    if (
      !draft.id ||
      !draft.text.trim() ||
      !Number.isFinite(Date.parse(draft.updatedAt)) ||
      !['single', 'all-group'].includes(draft.room.type) ||
      draft.room.groupIds.length === 0 ||
      new Set(draft.room.groupIds).size !== draft.room.groupIds.length ||
      (draft.room.type === 'single' && draft.room.groupIds.length !== 1)
    )
      throw new Error('LEAF_DRAFT_INVALID');
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(draft.id)
    )
      throw new Error('LEAF_DRAFT_INVALID');
    const pending: PendingDraft = { requestId: draft.id, draft: structuredClone(draft) };
    const existing = await this.cache.read<PendingDraft>(accountId, `draft:${draft.id}`);
    if (existing && JSON.stringify(existing.draft) !== JSON.stringify(draft))
      throw new Error('LEAF_DRAFT_ID_REUSE');
    await this.cache.write(accountId, `draft:${pending.requestId}`, pending);
    return pending;
  }

  async pending(accountId: string): Promise<PendingDraft[]> {
    const entries = await Promise.all(
      this.cache
        .names(accountId, 'draft:')
        .map((name) => this.cache.read<PendingDraft>(accountId, name)),
    );
    return entries
      .filter((entry): entry is PendingDraft => entry !== null)
      .sort((a, b) => a.draft.updatedAt.localeCompare(b.draft.updatedAt));
  }

  async upload(accountId: string, send: (entry: LeafDraft) => Promise<LeafDraft>): Promise<number> {
    const binding = this.cache.binding;
    const assertCurrent = () => {
      if (!this.cache.isUnlocked(accountId) || this.cache.binding !== binding)
        throw new Error('LEAF_CACHE_LOCKED');
    };
    assertCurrent();
    let count = 0;
    const entries = await this.pending(accountId);
    assertCurrent();
    for (const pending of entries) {
      assertCurrent();
      const saved = await send(pending.draft);
      assertCurrent();
      if (
        saved.id !== pending.draft.id ||
        saved.text !== pending.draft.text ||
        saved.updatedAt !== pending.draft.updatedAt ||
        saved.room.type !== pending.draft.room.type ||
        JSON.stringify(saved.room.groupIds) !== JSON.stringify(pending.draft.room.groupIds)
      ) {
        throw new Error('LEAF_DRAFT_ACK_MISMATCH');
      }
      this.cache.remove(accountId, `draft:${pending.requestId}`);
      count += 1;
    }
    return count;
  }
}

export const leafCache = new LeafCache();
export const leafOutbox = new LeafOutbox(leafCache);
if (typeof window !== 'undefined') {
  const channel =
    typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('leaf-session-lock');
  if (channel)
    channel.onmessage = (event: MessageEvent<string>) => {
      if (event.data === 'lock')
        window.dispatchEvent(new CustomEvent('leaf:lock', { detail: { remote: true } }));
      else if (event.data === 'ready') window.dispatchEvent(new Event('leaf:remote-ready'));
    };
  window.addEventListener('leaf:lock', (event) => {
    const accountId = leafCache.activeAccountId;
    leafCache.lock();
    if (accountId) lockRefresh(accountId);
    if (!(event instanceof CustomEvent && event.detail?.remote === true))
      channel?.postMessage('lock');
  });
  window.addEventListener('leaf:ready', () => channel?.postMessage('ready'));
}

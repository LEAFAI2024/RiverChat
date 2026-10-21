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
  constructor(
    private readonly storage?: CacheStorage,
    private readonly webCrypto?: Crypto,
  ) {}

  private get crypto(): Crypto {
    return this.webCrypto ?? globalThis.crypto;
  }

  private get store(): CacheStorage {
    return this.storage ?? globalThis.localStorage;
  }

  private prefix(accountId: string): string {
    return `leaf:v1:${encodeURIComponent(accountId)}:`;
  }

  private token(accountId: string): { key: CryptoKey; epoch: number } {
    if (this.accountId !== accountId || !this.key) throw new Error('LEAF_CACHE_LOCKED');
    return { key: this.key, epoch: this.epoch };
  }

  private check(accountId: string, epoch: number): void {
    if (this.accountId !== accountId || !this.key || this.epoch !== epoch)
      throw new Error('LEAF_CACHE_LOCKED');
  }

  async unlock(accountId: string, rawKey: string): Promise<void> {
    if (!accountId) throw new Error('LEAF_ACCOUNT_REQUIRED');
    this.lock();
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

  lock(): void {
    this.epoch += 1;
    this.key = null;
    this.accountId = null;
  }

  get generation(): number {
    return this.epoch;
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
    this.store.setItem(storageKey, JSON.stringify(record));
  }

  async read<T>(accountId: string, name: string): Promise<T | null> {
    const token = this.token(accountId);
    const storageKey = `${this.prefix(accountId)}${name}`;
    const serialized = this.store.getItem(storageKey);
    if (serialized === null) return null;
    const record = JSON.parse(serialized) as CipherRecord;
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
    return JSON.parse(new TextDecoder().decode(plaintext)) as T;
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
  preserveUnreadable(accountId: string, name: string): void {
    this.token(accountId);
    const storageKey = `${this.prefix(accountId)}${name}`;
    const serialized = this.store.getItem(storageKey);
    if (serialized === null) throw new Error('LEAF_CACHE_PRESERVATION_FAILED');
    const archiveKey = `${storageKey}:preserved:${this.crypto.randomUUID()}`;
    const archive = JSON.stringify({ storageKey, serialized });
    this.store.setItem(archiveKey, archive);
    if (this.store.getItem(archiveKey) !== archive)
      throw new Error('LEAF_CACHE_PRESERVATION_FAILED');
    this.store.setItem(`${storageKey}:preserved`, 'true');
  }

  hasPreserved(accountId: string, name: string): boolean {
    this.token(accountId);
    return this.store.getItem(`${this.prefix(accountId)}${name}:preserved`) === 'true';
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
    let count = 0;
    for (const pending of await this.pending(accountId)) {
      if (!this.cache.isUnlocked(accountId)) throw new Error('LEAF_CACHE_LOCKED');
      const saved = await send(pending.draft);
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

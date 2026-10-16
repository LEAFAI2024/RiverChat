import { webcrypto } from 'node:crypto';
import { TextDecoder, TextEncoder } from 'node:util';
import { serialize, deserialize } from 'node:v8';
import { AxiosError } from 'axios';
import { waitFor } from '@testing-library/react';
import { LocalStorageKeys, request } from 'librechat-data-provider';
import type { CachedLeafContext } from '~/data-provider/Leaf/cache';
import { leafCache } from '~/data-provider/Leaf/cache';
import { beginLeafSession, lockActiveLeafSession } from '~/data-provider/Leaf/session';
import {
  configureNativeComposer,
  captureNativeComposerLease,
  nativeComposer,
} from '~/data-provider/Leaf/native-composer';
import {
  getDraft,
  getFilesDraft,
  getNewConversationDraftId,
  setDraft,
  setFilesDraft,
} from './drafts';

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
Object.defineProperty(globalThis, 'TextEncoder', { value: TextEncoder });
Object.defineProperty(globalThis, 'TextDecoder', { value: TextDecoder });
Object.defineProperty(globalThis, 'structuredClone', {
  value: (value: unknown) => deserialize(serialize(value)),
  configurable: true,
});
const fixtureKeys = new Map<string, string>();

/** Synthetic authenticated contexts and owned cache; actual controller/utilities/AES, HTTP offline fixture. */
async function authenticateFixture(accountId: string): Promise<void> {
  beginLeafSession(accountId);
  let key = fixtureKeys.get(accountId);
  if (!key) {
    key = Buffer.from(webcrypto.getRandomValues(new Uint8Array(32))).toString('base64');
    fixtureKeys.set(accountId, key);
  }
  await leafCache.unlock(accountId, key);
  const context: CachedLeafContext = {
    accountId,
    room: {
      type: 'single',
      groupIds: ['764'],
      state: 'READY',
      updatedAt: new Date().toISOString(),
    },
    servedAt: new Date().toISOString(),
    sessionExpiresAt: new Date(Date.now() + 86400000).toISOString(),
    cacheMaxAgeMs: 72 * 3600000,
    groups: [
      {
        groupId: '764',
        name: 'Synthetic test Group',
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
  };
  if ((await leafCache.read(accountId, 'composer-v1')) === null) {
    await leafCache.write(accountId, 'composer-v1', { version: 1, records: [], operations: [] });
  }
  configureNativeComposer('leaf', context);
  await nativeComposer.initialize(context);
}

const persistOffline = () => waitFor(() => expect(nativeComposer.getStatus()).toBe('local'));

describe('required native composer Leaf account isolation', () => {
  const slot = getNewConversationDraftId(0);
  beforeEach(() => {
    localStorage.clear();
    fixtureKeys.clear();
    jest.spyOn(request, 'get').mockRejectedValue(new AxiosError('SYNTHETIC_NETWORK_OUTAGE'));
    jest.spyOn(request, 'post').mockRejectedValue(new AxiosError('SYNTHETIC_NETWORK_OUTAGE'));
  });
  afterEach(() => {
    lockActiveLeafSession();
    localStorage.clear();
    fixtureKeys.clear();
    jest.restoreAllMocks();
  });

  test('Leaf text must not be written into the legacy ownerless Base64 key', async () => {
    await authenticateFixture('synthetic-composer-A');
    setDraft({ id: slot, value: 'Synthetic account A unsent text', persistExact: true });
    await persistOffline();
    expect(localStorage.getItem(`${LocalStorageKeys.TEXT_DRAFT}${slot}`)).toBeNull();
    expect(JSON.stringify(localStorage)).not.toContain('Synthetic account A unsent text');
  });

  test('B cannot restore A text from the same new-chat slot', async () => {
    await authenticateFixture('synthetic-composer-A');
    setDraft({ id: slot, value: 'Synthetic A private draft', persistExact: true });
    await persistOffline();
    lockActiveLeafSession();
    await authenticateFixture('synthetic-composer-B');
    expect(getDraft(slot)).not.toBe('Synthetic A private draft');
  });

  test('B cannot restore A pending paste metadata from the same new-chat slot', async () => {
    await authenticateFixture('synthetic-composer-A');
    setFilesDraft(slot, {
      fileIds: ['synthetic-pending-paste-id'],
      pendingPastes: {
        'synthetic-pending-paste-id': { text: 'Synthetic A pending paste', selectionStart: 0 },
      },
    });
    await persistOffline();
    lockActiveLeafSession();
    await authenticateFixture('synthetic-composer-B');
    expect(getFilesDraft(slot).fileIds).not.toContain('synthetic-pending-paste-id');
    expect(getFilesDraft(slot).pendingPastes['synthetic-pending-paste-id']).toBeUndefined();
  });

  test('A can recover its own draft after B saves a different draft in the same slot', async () => {
    await authenticateFixture('synthetic-composer-A');
    setDraft({ id: slot, value: 'Synthetic A durable draft', persistExact: true });
    await persistOffline();
    lockActiveLeafSession();
    await authenticateFixture('synthetic-composer-B');
    setDraft({ id: slot, value: 'Synthetic B durable draft', persistExact: true });
    await persistOffline();
    lockActiveLeafSession();
    await authenticateFixture('synthetic-composer-A');
    expect(getDraft(slot)).toBe('Synthetic A durable draft');
  });
  test('B cannot restore the contents of A pending paste after the lifetime changes', async () => {
    await authenticateFixture('synthetic-composer-A');
    setFilesDraft(slot, {
      fileIds: ['synthetic-paste-content-id'],
      pendingPastes: {
        'synthetic-paste-content-id': { text: 'Synthetic A paste content', selectionStart: 0 },
      },
    });
    await persistOffline();
    lockActiveLeafSession();
    await authenticateFixture('synthetic-composer-B');
    expect(getFilesDraft(slot).pendingPastes['synthetic-paste-content-id']).toBeUndefined();
  });

  test('a retired A caller lease cannot write text into B or a new A lifetime', async () => {
    await authenticateFixture('synthetic-composer-A');
    const retired = captureNativeComposerLease(slot);
    if (!retired) throw new Error('FIXTURE_LEAF_LEASE_MISSING');
    lockActiveLeafSession();
    await authenticateFixture('synthetic-composer-B');
    setDraft({ id: slot, value: 'Synthetic retired A text', lease: retired, persistExact: true });
    expect(getDraft(slot)).toBe('');
    lockActiveLeafSession();
    await authenticateFixture('synthetic-composer-A');
    setDraft({ id: slot, value: 'Synthetic retired A text', lease: retired, persistExact: true });
    expect(getDraft(slot)).toBe('');
    expect(nativeComposer.getStatus()).toBe('local');
  });
});

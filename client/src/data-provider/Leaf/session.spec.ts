import { webcrypto } from 'node:crypto';
import type { LeafContext } from 'librechat-data-provider';
import {
  beginLeafSession,
  canRecheckRemoteLeafLogin,
  captureLeafSession,
  isLeafSessionCurrent,
  lockActiveLeafSession,
  subscribeLeafSession,
} from './session';
import { leafCache } from './cache';

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });

describe('browser-app Leaf session lifetime', () => {
  afterEach(() => lockActiveLeafSession());
  test('lock remains authoritative until explicit fresh login, including A/B/A captures', () => {
    beginLeafSession('A');
    const old = captureLeafSession('A');
    expect(isLeafSessionCurrent(old)).toBe(true);
    lockActiveLeafSession();
    expect(isLeafSessionCurrent(captureLeafSession('B'))).toBe(false);
    expect(isLeafSessionCurrent(captureLeafSession('A'))).toBe(false);
    beginLeafSession('B');
    expect(isLeafSessionCurrent(old)).toBe(false);
    beginLeafSession('A');
    expect(isLeafSessionCurrent(old)).toBe(false);
    expect(isLeafSessionCurrent(captureLeafSession('A'))).toBe(true);
  });
  test('login/logout lock synchronously retire the cache without any mounted hook', async () => {
    beginLeafSession('A');
    const context: LeafContext = {
      accountId: 'A',
      cacheKey: Buffer.from(webcrypto.getRandomValues(new Uint8Array(32))).toString('base64'),
      groups: [],
      room: null,
      cacheMaxAgeMs: 1000,
      servedAt: new Date().toISOString(),
      sessionExpiresAt: new Date(Date.now() + 60000).toISOString(),
    };
    await leafCache.unlock(context.accountId, context.cacheKey);
    const captured = captureLeafSession('A');
    expect(leafCache.isUnlocked('A')).toBe(true);
    lockActiveLeafSession();
    expect(leafCache.isUnlocked('A')).toBe(false);
    expect(isLeafSessionCurrent(captured)).toBe(false);
    beginLeafSession('A');
    expect(leafCache.isUnlocked('A')).toBe(false);
    expect(isLeafSessionCurrent(captured)).toBe(false);
  });
  test('external lock event persists independently of subscriber mounting', () => {
    beginLeafSession('A');
    const listener = jest.fn();
    const unsubscribe = subscribeLeafSession(listener);
    unsubscribe();
    window.dispatchEvent(new Event('leaf:lock'));
    expect(listener).not.toHaveBeenCalled();
    expect(isLeafSessionCurrent(captureLeafSession('A'))).toBe(false);
    expect(() => beginLeafSession(' ')).toThrow('LEAF_ACCOUNT_MISSING');
    expect(isLeafSessionCurrent(captureLeafSession('A'))).toBe(false);
  });
  test('remote login completion requests a fresh verification without unlocking this document', () => {
    beginLeafSession('A');
    lockActiveLeafSession();
    const oldValue = localStorage.getItem('leaf:session:restriction:v1');
    expect(oldValue).not.toBeNull();
    expect(canRecheckRemoteLeafLogin()).toBe(false);
    const ready = jest.fn();
    window.addEventListener('leaf:remote-ready', ready);
    try {
      localStorage.removeItem('leaf:session:restriction:v1');
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: 'leaf:session:restriction:v1',
          oldValue,
          newValue: null,
        }),
      );
      expect(ready).toHaveBeenCalledTimes(1);
      expect(canRecheckRemoteLeafLogin()).toBe(true);
      expect(isLeafSessionCurrent(captureLeafSession('A'))).toBe(false);
    } finally {
      window.removeEventListener('leaf:remote-ready', ready);
    }
  });
  test('a ready signal never rechecks an active session or one with a retained lock', () => {
    beginLeafSession('A');
    expect(canRecheckRemoteLeafLogin()).toBe(false);
    lockActiveLeafSession();
    expect(canRecheckRemoteLeafLogin()).toBe(false);
  });
  test('fresh login announces readiness only after the local session becomes active', () => {
    const ready = jest.fn(() => {
      expect(isLeafSessionCurrent(captureLeafSession('A'))).toBe(true);
    });
    window.addEventListener('leaf:ready', ready);
    try {
      beginLeafSession('A');
      expect(ready).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener('leaf:ready', ready);
    }
  });
});

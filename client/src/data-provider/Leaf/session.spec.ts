import { webcrypto } from 'node:crypto';
import type { LeafContext } from 'librechat-data-provider';
import { leafCache } from './cache';
import {
  beginLeafSession,
  captureLeafSession,
  isLeafSessionCurrent,
  lockActiveLeafSession,
  subscribeLeafSession,
} from './session';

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
});

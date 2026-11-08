import { webcrypto } from 'node:crypto';
import { request } from 'librechat-data-provider';
import { TextEncoder, TextDecoder } from 'node:util';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { LeafContext } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import {
  captureAuthAttempt,
  captureLeafInitialization,
  getLeafSessionState,
  lockActiveLeafSession,
} from './session';
import { restoreLeafStartup } from './startup';
import { useLeafContext } from './hooks';
import { leafCache } from './cache';

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
Object.defineProperty(globalThis, 'TextEncoder', { value: TextEncoder });
Object.defineProperty(globalThis, 'TextDecoder', { value: TextDecoder });

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test('a consumer mounting during startup key import does not retire authenticated initialization', async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const context: LeafContext = {
    accountId: 'A',
    cacheKey: Buffer.from(webcrypto.getRandomValues(new Uint8Array(32))).toString('base64'),
    groups: [],
    room: null,
    cacheMaxAgeMs: 1000,
    servedAt: new Date().toISOString(),
    sessionExpiresAt: new Date(Date.now() + 60000).toISOString(),
  };
  const started = deferred();
  const release = deferred();
  const realImport = crypto.subtle.importKey.bind(crypto.subtle);
  const read = jest.spyOn(request, 'get').mockResolvedValue(context);
  const importing = jest
    .spyOn(crypto.subtle, 'importKey')
    .mockImplementationOnce(async (...args) => {
      started.resolve();
      await release.promise;
      return realImport(...args);
    });
  expect(getLeafSessionState()).toBe('uninitialized');
  const restoration = restoreLeafStartup(
    'A',
    'synthetic-token',
    captureLeafInitialization(),
    captureAuthAttempt(),
  ).then(
    (snapshot) => ({ snapshot }),
    (error: Error) => ({ error }),
  );
  await started.promise;
  const generation = leafCache.generation;
  const consumer = renderHook(() => useLeafContext('A'), { wrapper });
  try {
    expect(leafCache.isUnlocked('A')).toBe(false);
    expect(leafCache.generation).toBe(generation);
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => {
      release.resolve();
      await restoration;
    });
    const outcome = await restoration;
    expect(outcome).toHaveProperty('snapshot.accountId', 'A');
    expect(leafCache.generation).toBeGreaterThanOrEqual(generation);
    await waitFor(() => expect(consumer.result.current.locked).toBe(false));
    expect(getLeafSessionState()).toBe('active');
  } finally {
    release.resolve();
    await restoration;
    consumer.unmount();
    client.clear();
    importing.mockRestore();
    read.mockRestore();
    lockActiveLeafSession();
  }
});

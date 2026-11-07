import { webcrypto } from 'node:crypto';
import axios, { AxiosError, AxiosHeaders } from 'axios';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { WhatsAppSendRequest } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import type { WhatsAppMessage } from '../../../../packages/data-provider/src/whatsapp';
import type { WhatsAppSendDecision } from './whatsappSend';
import { beginLeafSession, captureLeafSession, lockActiveLeafSession } from './session';
import { whatsappAcknowledgedMessagesQueryKey } from './whatsapp';
import { useWhatsAppSend } from './whatsappSend';

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
const owner = { userId: 'send-hook-owner', accountId: 'personal/a', chatId: 'chat/a@chat' };
const clients: QueryClient[] = [];

beforeEach(() => {
  jest.restoreAllMocks();
  localStorage.clear();
  beginLeafSession(owner.userId);
  jest.spyOn(axios, 'post').mockRejectedValue(new Error('UNKNOWN_NETWORK_RESULT'));
  jest.spyOn(axios, 'get').mockRejectedValue(new Error('STATUS_NETWORK_FAILURE'));
});
afterEach(() => {
  cleanup();
  lockActiveLeafSession();
  clients.forEach((client) => client.clear());
  clients.length = 0;
  localStorage.clear();
  jest.restoreAllMocks();
});

function mount(
  props = owner,
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  }),
) {
  clients.push(client);
  const generation = captureLeafSession(props.userId).generation;
  const root = ['leaf-whatsapp', props.userId, generation, props.accountId];
  const attemptKey = [...root, 'manual-send', props.chatId];
  const historyKey = [...attemptKey, 'uncertain-history'];
  const featureKey = ['leaf-whatsapp', props.userId, generation, undefined, 'features'];
  const connectionKey = [...root, 'connection'];
  client.setQueryData(featureKey, { connections: true, manualSend: true, dailySummary: false });
  client.setQueryData(connectionKey, { accountId: props.accountId, verifiedConnected: true });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const hook = renderHook(
    ({ userId, accountId, chatId }) => useWhatsAppSend(userId, accountId, chatId),
    { initialProps: props, wrapper },
  );
  const pending = () => client.getQueryData<WhatsAppSendRequest>(attemptKey)!;
  const start = async () => {
    act(() => hook.result.current.send('OK\n'));
    await waitFor(() => expect(hook.result.current.isError).toBe(true));
    return pending();
  };
  const prove = async () => {
    const input = pending();
    jest.spyOn(axios, 'get').mockResolvedValue({
      data: {
        accountId: props.accountId,
        chatId: props.chatId,
        clientRequestId: input.clientRequestId,
        status: 'uncertain',
        errorCode: 'ACK_UNKNOWN',
      },
    });
    act(() => hook.result.current.recover());
    await waitFor(() => expect(hook.result.current.canSendNew('Different message')).toBe(true));
    return input;
  };
  return {
    ...hook,
    client,
    start,
    prove,
    pending,
    attemptKey,
    historyKey,
    featureKey,
    connectionKey,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function storedSendLedgerEntries() {
  return Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index))
    .filter((key): key is string => key?.startsWith('leaf:whatsapp:send-ledger:v1:') ?? false)
    .map((key) => ({ key, raw: localStorage.getItem(key) }));
}

function storedSendLedgerRequestIds() {
  const requestIds = new Set<string>();
  for (const { key, raw } of storedSendLedgerEntries()) {
    const requestMarker = key.lastIndexOf(':request:');
    if (requestMarker >= 0) {
      const requestId = key.slice(requestMarker + ':request:'.length);
      if (raw === 'pending') requestIds.add(requestId);
      else if (raw === 'resolved' || raw === 'reviewed') requestIds.delete(requestId);
      continue;
    }
    if (raw === null) continue;
    const parsed = JSON.parse(raw) as { version?: number; requestIds?: string[] };
    if (parsed.version === 1 && Array.isArray(parsed.requestIds))
      parsed.requestIds.forEach((requestId) => requestIds.add(requestId));
  }
  return [...requestIds];
}

function legacySendLedgerKey() {
  return `leaf:whatsapp:send-ledger:v1:${[owner.userId, owner.accountId, owner.chatId]
    .map(encodeURIComponent)
    .join(':')}`;
}

test('send returns the accepted request ID and explicitly refuses a second in-flight dispatch', async () => {
  const hook = mount();
  let accepted!: WhatsAppSendDecision;
  let refused!: WhatsAppSendDecision;
  act(() => {
    accepted = hook.result.current.send('Approved message');
    refused = hook.result.current.send('Approved message');
  });
  expect(accepted).toEqual({ accepted: true, clientRequestId: hook.pending().clientRequestId });
  expect(refused).toEqual({ accepted: false, reason: 'WHATSAPP_SEND_REFUSED' });
  await waitFor(() => expect(axios.post).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(hook.result.current.isError).toBe(true));
});

test('allows a distinct send after an acknowledged send when archive-pending ledger persistence fails', async () => {
  const config = { headers: new AxiosHeaders() };
  const syncFailure = new AxiosError('SYNC_FAILED', 'ERR_BAD_REQUEST', config, undefined, {
    data: { error_code: 'WHATSAPP_SYNC_FAILED' },
    status: 400,
    statusText: 'Bad Request',
    headers: new AxiosHeaders(),
    config,
  });
  const originalSetItem = Storage.prototype.setItem;
  const setItem = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
    this: Storage,
    key: string,
    value: string,
  ) {
    if (value === 'archive_pending') throw new DOMException('Quota exceeded', 'QuotaExceededError');
    return originalSetItem.call(this, key, value);
  });
  const sendInputs: WhatsAppSendRequest[] = [];
  jest.spyOn(axios, 'post').mockImplementation(async (url, body?: unknown) => {
    if (String(url).includes('/send?')) {
      const input = JSON.parse(String(body)) as WhatsAppSendRequest;
      sendInputs.push(input);
      return {
        data: {
          accountId: owner.accountId,
          chatId: owner.chatId,
          clientRequestId: input.clientRequestId,
          status: 'sent',
          providerMessageId: `provider-storage-ack-${sendInputs.length}`,
          acknowledgedAt: '2026-11-03T02:54:00.000Z',
          providerHistory: 'stored',
        },
      };
    }
    if (String(url).endsWith('/sync')) throw syncFailure;
    throw new Error('UNEXPECTED_WHATSAPP_POST');
  });
  jest.spyOn(axios, 'get').mockImplementation(async (url) => {
    const providerMessageId = String(url).slice(String(url).lastIndexOf('/') + 1);
    return {
      data: {
        id: decodeURIComponent(providerMessageId),
        chatId: owner.chatId,
        timestamp: '2026-11-03T02:54:01.000Z',
        fromMe: true,
      },
    };
  });
  const hook = mount();

  act(() => hook.result.current.send('Sent once'));
  await waitFor(() => expect(hook.result.current.data?.status).toBe('sent'));

  expect(hook.result.current.isError).toBe(false);
  expect(hook.result.current.archiveError).toBeDefined();
  expect(hook.result.current.ledgerPersistenceError).toBe(true);
  expect(hook.result.current.unresolved).toBe(false);
  let secondDecision: ReturnType<typeof hook.result.current.send> | undefined;
  act(() => {
    secondDecision = hook.result.current.send('A distinct second message');
  });
  expect(secondDecision?.accepted).toBe(true);
  await waitFor(() => expect(sendInputs).toHaveLength(2));
  expect(sendInputs.map(({ text }) => text)).toEqual(['Sent once', 'A distinct second message']);
  expect(setItem).toHaveBeenCalledWith(expect.stringContaining(':request:'), 'archive_pending');
});

test('allows a distinct new send while an earlier archive retry and an uncertain send coexist', async () => {
  const retrySync = deferred<{ data: object }>();
  const inputs: WhatsAppSendRequest[] = [];
  let syncCount = 0;
  jest.spyOn(axios, 'post').mockImplementation(async (url, body?: unknown) => {
    if (String(url).includes('/send?')) {
      const input = JSON.parse(String(body)) as WhatsAppSendRequest;
      inputs.push(input);
      if (inputs.length > 1) throw new Error('UNKNOWN_NETWORK_RESULT');
      return {
        data: {
          accountId: owner.accountId,
          chatId: owner.chatId,
          clientRequestId: input.clientRequestId,
          status: 'sent',
          providerMessageId: 'provider-archive-retry',
          acknowledgedAt: '2026-11-03T02:54:00.000Z',
          providerHistory: 'stored',
        },
      };
    }
    if (String(url).endsWith('/sync')) {
      syncCount += 1;
      if (syncCount === 1) throw new Error('SYNC_FAILED');
      return retrySync.promise;
    }
    throw new Error('UNEXPECTED_WHATSAPP_POST');
  });
  const hook = mount();
  act(() => hook.result.current.send('First acknowledged message'));
  await waitFor(() => expect(hook.result.current.archiveError).toBeDefined());
  act(() => hook.result.current.retryArchive());
  await waitFor(() => expect(hook.result.current.archiveRetrying).toBe(true));
  act(() => hook.result.current.send('Second uncertain message'));
  await waitFor(() => expect(hook.result.current.isError).toBe(true));

  expect(hook.result.current.canSendNew('Second uncertain message')).toBe(false);
  let duplicate: WhatsAppSendDecision | undefined;
  act(() => {
    duplicate = hook.result.current.sendNew('Second uncertain message');
  });
  expect(duplicate?.accepted).toBe(false);
  expect(inputs).toHaveLength(2);
  expect(hook.result.current.canSendNew('Third distinct message')).toBe(true);
  let decision: WhatsAppSendDecision | undefined;
  act(() => {
    decision = hook.result.current.sendNew('Third distinct message');
  });
  expect(decision?.accepted).toBe(true);
  await waitFor(() =>
    expect(inputs.map(({ text }) => text)).toEqual([
      'First acknowledged message',
      'Second uncertain message',
      'Third distinct message',
    ]),
  );
  expect(storedSendLedgerRequestIds()).toContain(inputs[1].clientRequestId);
  retrySync.resolve({
    data: { captured: 1, reconciled: 0, sourceCursor: 3, source: 'local_wacli_store' },
  });
  await waitFor(() => expect(hook.result.current.archiveRetrying).toBe(false));
});

test('retries a busy archive refresh without dispatching the acknowledged message again', async () => {
  const config = { headers: new AxiosHeaders() };
  const syncRunning = new AxiosError('SYNC_RUNNING', 'ERR_BAD_REQUEST', config, undefined, {
    data: { error_code: 'WHATSAPP_SYNC_RUNNING' },
    status: 409,
    statusText: 'Conflict',
    headers: new AxiosHeaders(),
    config,
  });
  let syncAttempts = 0;
  const post = jest.spyOn(axios, 'post').mockImplementation(async (url, body?: unknown) => {
    if (String(url).includes('/send?')) {
      const input = JSON.parse(String(body)) as WhatsAppSendRequest;
      return {
        data: {
          accountId: owner.accountId,
          chatId: owner.chatId,
          clientRequestId: input.clientRequestId,
          status: 'sent',
          providerMessageId: 'provider-message-acknowledged',
          acknowledgedAt: '2026-11-03T02:54:00.000Z',
          providerHistory: 'stored',
        },
      };
    }
    if (String(url).endsWith('/sync')) {
      syncAttempts += 1;
      if (syncAttempts === 1) throw syncRunning;
      return {
        data: {
          captured: 1,
          reconciled: 0,
          sourceCursor: 3,
          source: 'local_wacli_store',
        },
      };
    }
    throw new Error('UNEXPECTED_WHATSAPP_POST');
  });
  jest.spyOn(axios, 'get').mockResolvedValue({
    data: {
      id: 'provider-message-acknowledged',
      chatId: owner.chatId,
      timestamp: '2026-11-03T02:54:01.000Z',
      fromMe: true,
    },
  });
  const hook = mount();

  act(() => hook.result.current.send('Sent once'));
  await waitFor(() => expect(hook.result.current.data?.status).toBe('sent'), { timeout: 3000 });

  expect(hook.result.current.archiveError).toBeUndefined();
  expect(syncAttempts).toBe(2);
  expect(post.mock.calls.filter(([url]) => String(url).includes('/send?'))).toHaveLength(1);
  expect(storedSendLedgerRequestIds()).toEqual([]);
});

test('waits for the acknowledged message to enter the archive before finishing the send UI update', async () => {
  const config = { headers: new AxiosHeaders() };
  const messageMissing = new AxiosError('MESSAGE_NOT_FOUND', 'ERR_BAD_REQUEST', config, undefined, {
    data: { error_code: 'WHATSAPP_MESSAGE_NOT_FOUND' },
    status: 404,
    statusText: 'Not Found',
    headers: new AxiosHeaders(),
    config,
  });
  let syncAttempts = 0;
  const post = jest.spyOn(axios, 'post').mockImplementation(async (url, body?: unknown) => {
    if (String(url).includes('/send?')) {
      const input = JSON.parse(String(body)) as WhatsAppSendRequest;
      return {
        data: {
          accountId: owner.accountId,
          chatId: owner.chatId,
          clientRequestId: input.clientRequestId,
          status: 'sent',
          providerMessageId: 'provider-message-late-capture',
          acknowledgedAt: '2026-11-03T02:54:00.000Z',
          providerHistory: 'stored',
        },
      };
    }
    if (String(url).endsWith('/sync')) {
      syncAttempts += 1;
      return {
        data: {
          captured: syncAttempts === 1 ? 0 : 1,
          reconciled: 0,
          sourceCursor: syncAttempts,
          source: 'local_wacli_store',
        },
      };
    }
    throw new Error('UNEXPECTED_WHATSAPP_POST');
  });
  let messageReads = 0;
  const get = jest.spyOn(axios, 'get').mockImplementation(async (url) => {
    if (!String(url).includes('/chats/')) throw new Error('UNEXPECTED_WHATSAPP_GET');
    messageReads += 1;
    if (messageReads === 1) throw messageMissing;
    return {
      data: {
        id: 'provider-message-late-capture',
        chatId: owner.chatId,
        timestamp: '2026-11-03T02:54:01.000Z',
        fromMe: true,
      },
    };
  });
  const hook = mount();

  act(() => hook.result.current.send('Sent once'));
  await waitFor(() => expect(hook.result.current.data?.status).toBe('sent'), { timeout: 3000 });

  expect(hook.result.current.archiveError).toBeUndefined();
  expect(syncAttempts).toBe(2);
  expect(get).toHaveBeenCalledTimes(2);
  expect(post.mock.calls.filter(([url]) => String(url).includes('/send?'))).toHaveLength(1);
});

test('shows an acknowledged image message while the archive refresh is still pending', async () => {
  const hook = mount();
  const generation = captureLeafSession(owner.userId).generation;
  const upload = {
    uploadId: 'upload-image-1',
    chatId: owner.chatId,
    filename: 'site-photo.png',
    mimeType: 'image/png',
    byteLength: 16,
    sha256: 'a'.repeat(64),
    expiresAt: '2026-11-03T03:54:00.000Z',
  };
  const sync = deferred<{
    data: {
      captured: number;
      reconciled: number;
      sourceCursor: number;
      source: 'local_wacli_store';
    };
  }>();
  const post = jest.spyOn(axios, 'post').mockImplementation(async (url, body?: unknown) => {
    if (String(url).includes('/send?')) {
      const input = JSON.parse(String(body)) as WhatsAppSendRequest;
      return {
        data: {
          accountId: owner.accountId,
          chatId: owner.chatId,
          clientRequestId: input.clientRequestId,
          status: 'sent',
          providerMessageId: 'provider-image-acknowledged',
          acknowledgedAt: '2026-11-03T02:54:00.000Z',
          providerHistory: 'stored',
        },
      };
    }
    if (String(url).endsWith('/sync')) return sync.promise;
    throw new Error('UNEXPECTED_WHATSAPP_POST');
  });
  jest.spyOn(axios, 'get').mockResolvedValue({
    data: {
      id: 'provider-image-acknowledged',
      chatId: owner.chatId,
      timestamp: '2026-11-03T02:54:01.000Z',
      fromMe: true,
      text: 'See attached',
      media: { type: 'image', mimeType: upload.mimeType, filename: upload.filename },
    },
  });

  act(() =>
    hook.result.current.send('See attached', { attachment: { uploadId: upload.uploadId } }, upload),
  );
  await waitFor(() => expect(post).toHaveBeenCalledTimes(2));

  const messageKey = whatsappAcknowledgedMessagesQueryKey(
    owner.userId,
    generation,
    owner.accountId,
    owner.chatId,
  );
  const cached = hook.client.getQueryData<WhatsAppMessage[]>(messageKey);
  expect(cached).toContainEqual(
    expect.objectContaining({
      id: 'provider-image-acknowledged',
      chatId: owner.chatId,
      fromMe: true,
      text: 'See attached',
      media: expect.objectContaining({
        type: 'image',
        filename: upload.filename,
        mimeType: upload.mimeType,
      }),
    }),
  );

  sync.resolve({
    data: { captured: 1, reconciled: 0, sourceCursor: 1, source: 'local_wacli_store' },
  });
  await waitFor(() => expect(hook.result.current.data?.status).toBe('sent'));
  expect(post.mock.calls.filter(([url]) => String(url).includes('/send?'))).toHaveLength(1);
  const sendCall = post.mock.calls.find(([url]) => String(url).includes('/send?'));
  expect(JSON.parse(String(sendCall?.[1]))).not.toHaveProperty('attachmentDisplay');
  expect(JSON.parse(String(sendCall?.[1]))).not.toHaveProperty('attachmentProof');
});

test('reload restores only request IDs and blocks a new send until the prior status is conclusive', async () => {
  const first = mount();
  const original = await first.start();
  const savedLedger = storedSendLedgerEntries();
  expect(storedSendLedgerRequestIds()).toEqual([original.clientRequestId]);
  expect(savedLedger).toHaveLength(1);
  expect(savedLedger[0].raw).toBe('pending');
  expect(savedLedger[0].raw).not.toContain(original.text);

  first.unmount();
  lockActiveLeafSession();
  beginLeafSession(owner.userId);

  const restored = mount();
  expect(restored.result.current.unresolved).toBe(true);
  expect(restored.result.current.unresolvedRequestId).toBe(original.clientRequestId);
  let refused!: WhatsAppSendDecision;
  act(() => {
    refused = restored.result.current.send('OK\n');
  });
  expect(refused).toEqual({ accepted: false, reason: 'WHATSAPP_SEND_REFUSED' });
  expect(axios.post).toHaveBeenCalledTimes(1);

  jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({
      data: {
        accountId: owner.accountId,
        chatId: owner.chatId,
        clientRequestId: original.clientRequestId,
        status: 'uncertain',
      },
    })
    .mockResolvedValueOnce({
      data: {
        accountId: owner.accountId,
        chatId: owner.chatId,
        clientRequestId: original.clientRequestId,
        status: 'sent',
        providerMessageId: 'provider-message-1',
        acknowledgedAt: '2026-10-17T00:00:00.000Z',
        providerHistory: 'stored',
      },
    })
    .mockResolvedValueOnce({
      data: {
        id: 'provider-message-1',
        chatId: owner.chatId,
        timestamp: '2026-10-17T00:00:00.000Z',
        fromMe: true,
      },
    });
  jest.spyOn(axios, 'post').mockImplementation(async (url) => {
    if (String(url).endsWith('/sync'))
      return {
        data: { captured: 1, reconciled: 0, sourceCursor: 1, source: 'local_wacli_store' },
      };
    throw new Error('UNEXPECTED_WHATSAPP_POST');
  });

  act(() => restored.result.current.recover());
  await waitFor(() => expect(restored.result.current.data?.status).toBe('uncertain'));
  expect(restored.result.current.unresolved).toBe(true);
  expect(storedSendLedgerRequestIds()).toContain(original.clientRequestId);
  act(() => {
    refused = restored.result.current.send('OK\n');
  });
  expect(refused).toEqual({ accepted: false, reason: 'WHATSAPP_SEND_REFUSED' });
  expect(axios.post).toHaveBeenCalledTimes(1);

  act(() => restored.result.current.recover());
  await waitFor(() => expect(restored.result.current.data?.status).toBe('sent'));
  expect(restored.result.current.unresolved).toBe(false);
  expect(storedSendLedgerRequestIds()).toEqual([]);
  expect(storedSendLedgerEntries()).toEqual([]);
  expect(axios.get).toHaveBeenCalledTimes(3);
  expect(axios.get).toHaveBeenNthCalledWith(
    1,
    `/api/auth/leaf/whatsapp/accounts/personal%2Fa/sends/${original.clientRequestId}`,
    expect.any(Object),
  );
});

test('a reloaded uncertain request does not block a different message or lose its status', async () => {
  const first = mount();
  const original = await first.start();
  first.unmount();
  lockActiveLeafSession();
  beginLeafSession(owner.userId);

  const restored = mount();
  const nextText = 'RiverChat connection test';
  expect(restored.result.current.canSendNew(nextText)).toBe(true);
  expect(restored.result.current.canSendNew('')).toBe(false);
  expect(storedSendLedgerRequestIds()).toEqual([original.clientRequestId]);

  jest.spyOn(axios, 'post').mockImplementation(async (_url, body?: unknown) => {
    const input = JSON.parse(String(body)) as WhatsAppSendRequest;
    return {
      data: {
        accountId: owner.accountId,
        chatId: owner.chatId,
        clientRequestId: input.clientRequestId,
        status: 'sent',
        providerMessageId: 'provider-new',
        acknowledgedAt: '2026-10-20T00:00:00.000Z',
        providerHistory: 'failed',
      },
    };
  });
  act(() => restored.result.current.sendNew(nextText));
  await waitFor(() => expect(restored.result.current.data?.status).toBe('sent'));
  expect(axios.post).toHaveBeenCalledTimes(2);
  const next = JSON.parse(String(jest.mocked(axios.post).mock.calls[1][1])) as WhatsAppSendRequest;
  expect(next.clientRequestId).not.toBe(original.clientRequestId);
  expect(next.text).toBe(nextText);
  expect(storedSendLedgerRequestIds()).toEqual([original.clientRequestId]);
  expect(restored.result.current.reviewedRequestIds).toEqual([]);
  expect(storedSendLedgerEntries()).toContainEqual({
    key: `${legacySendLedgerKey()}:request:${original.clientRequestId}`,
    raw: 'pending',
  });
  expect(axios.get).not.toHaveBeenCalled();
  const legacyParser = storedSendLedgerEntries()
    .filter(({ key }) => key.startsWith(`${legacySendLedgerKey()}:request:`))
    .every(
      ({ key, raw }) =>
        /^[0-9a-f-]{36}$/i.test(key.slice(`${legacySendLedgerKey()}:request:`.length)) &&
        (raw === 'pending' || raw === 'resolved'),
    );
  expect(legacyParser).toBe(true);
});

test('recovering a new send leaves its uncertain predecessor unresolved', async () => {
  const first = mount();
  const original = await first.start();
  first.unmount();
  lockActiveLeafSession();
  beginLeafSession(owner.userId);

  const restored = mount();
  jest.spyOn(axios, 'get').mockResolvedValueOnce({
    data: {
      accountId: owner.accountId,
      chatId: owner.chatId,
      clientRequestId: original.clientRequestId,
      status: 'uncertain',
    },
  });
  act(() => restored.result.current.recover());
  await waitFor(() => expect(restored.result.current.canSendNew('New distinct text')).toBe(true));
  act(() => restored.result.current.sendNew('New distinct text'));
  await waitFor(() => expect(restored.result.current.isError).toBe(true));
  const next = JSON.parse(String(jest.mocked(axios.post).mock.calls[1][1])) as WhatsAppSendRequest;
  expect(storedSendLedgerRequestIds()).toEqual([original.clientRequestId, next.clientRequestId]);
  jest.spyOn(axios, 'get').mockResolvedValueOnce({
    data: {
      accountId: owner.accountId,
      chatId: owner.chatId,
      clientRequestId: next.clientRequestId,
      status: 'sent',
      providerMessageId: 'provider-recovered',
      acknowledgedAt: '2026-10-20T00:00:00.000Z',
      providerHistory: 'failed',
    },
  });
  act(() => restored.result.current.recover());
  await waitFor(() => expect(restored.result.current.data?.status).toBe('sent'));
  expect(storedSendLedgerRequestIds()).toEqual([original.clientRequestId]);
  expect(restored.result.current.reviewedRequestIds).toEqual([]);
  expect(storedSendLedgerEntries()).toContainEqual({
    key: `${legacySendLedgerKey()}:request:${original.clientRequestId}`,
    raw: 'pending',
  });
});

test('a duplicate from another device exposes the authorized prior request for status checks', async () => {
  const priorRequestId = webcrypto.randomUUID();
  const config = { headers: new AxiosHeaders() };
  jest.spyOn(axios, 'post').mockRejectedValue(
    new AxiosError('DUPLICATE', 'ERR_BAD_REQUEST', config, undefined, {
      data: {
        success: false,
        write_allowed: false,
        error_code: 'WHATSAPP_SEND_DUPLICATE_UNCERTAIN',
        manual_review_required: true,
        client_request_id: priorRequestId,
      },
      status: 409,
      statusText: 'Conflict',
      headers: new AxiosHeaders(),
      config,
    }),
  );
  const hook = mount();
  act(() => hook.result.current.send('Same content on another device'));
  await waitFor(() =>
    expect(hook.result.current.errorCode).toBe('WHATSAPP_SEND_DUPLICATE_UNCERTAIN'),
  );
  expect(jest.mocked(axios.post).mock.calls[0][0]).toContain(
    '/send?sendRecovery=prior-request-id-v1',
  );
  expect(hook.result.current.unresolvedRequestId).toBe(priorRequestId);
  expect(storedSendLedgerRequestIds()).toEqual([priorRequestId]);
  jest.spyOn(axios, 'get').mockResolvedValueOnce({
    data: {
      accountId: owner.accountId,
      chatId: owner.chatId,
      clientRequestId: priorRequestId,
      status: 'uncertain',
    },
  });
  act(() => hook.result.current.recover());
  await waitFor(() => expect(axios.get).toHaveBeenCalledTimes(1));
  expect(jest.mocked(axios.get).mock.calls[0][0]).toContain(priorRequestId);
});

test('a duplicate-content rejection keeps the earlier request available for status checks', async () => {
  const first = mount();
  const original = await first.start();
  first.unmount();
  lockActiveLeafSession();
  beginLeafSession(owner.userId);

  const restored = mount();
  jest.spyOn(axios, 'get').mockResolvedValue({
    data: {
      accountId: owner.accountId,
      chatId: owner.chatId,
      clientRequestId: original.clientRequestId,
      status: 'uncertain',
    },
  });
  act(() => restored.result.current.recover());
  await waitFor(() => expect(restored.result.current.canSendNew('Different text')).toBe(true));
  const config = { headers: new AxiosHeaders() };
  jest.spyOn(axios, 'post').mockRejectedValue(
    new AxiosError('DUPLICATE', 'ERR_BAD_REQUEST', config, undefined, {
      data: {
        success: false,
        write_allowed: false,
        error_code: 'WHATSAPP_SEND_DUPLICATE_UNCERTAIN',
        manual_review_required: true,
      },
      status: 409,
      statusText: 'Conflict',
      headers: new AxiosHeaders(),
      config,
    }),
  );
  act(() => restored.result.current.sendNew('Different text'));
  await waitFor(() =>
    expect(restored.result.current.errorCode).toBe('WHATSAPP_SEND_DUPLICATE_UNCERTAIN'),
  );
  expect(storedSendLedgerRequestIds()).toEqual([original.clientRequestId]);
  expect(restored.result.current.unresolvedRequestId).toBe(original.clientRequestId);
  act(() => restored.result.current.recover());
  await waitFor(() => expect(axios.get).toHaveBeenCalledTimes(2));
  expect(axios.get).toHaveBeenLastCalledWith(
    `/api/auth/leaf/whatsapp/accounts/personal%2Fa/sends/${original.clientRequestId}`,
    expect.any(Object),
  );
});

test('reload retains every uncertain-history ID and recovery advances across the ledger', async () => {
  const first = mount();
  const original = await first.start();
  await first.prove();
  act(() => first.result.current.sendNew('Second uncertain message'));
  await waitFor(() => expect(first.result.current.isError).toBe(true));
  const second = first.pending();
  const savedLedger = storedSendLedgerEntries();
  expect(new Set(storedSendLedgerRequestIds())).toEqual(
    new Set([original.clientRequestId, second.clientRequestId]),
  );
  expect(savedLedger).toHaveLength(2);
  expect(savedLedger.every(({ raw }) => raw === 'pending')).toBe(true);
  expect(savedLedger.every(({ raw }) => !raw?.includes(original.text))).toBe(true);
  expect(savedLedger.every(({ raw }) => !raw?.includes(second.text))).toBe(true);

  first.unmount();
  lockActiveLeafSession();
  beginLeafSession(owner.userId);
  const restored = mount();
  jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({
      data: {
        accountId: owner.accountId,
        chatId: owner.chatId,
        clientRequestId: original.clientRequestId,
        status: 'sent',
        providerMessageId: 'provider-message-1',
        acknowledgedAt: '2026-10-17T00:00:00.000Z',
        providerHistory: 'failed',
      },
    })
    .mockResolvedValueOnce({
      data: {
        accountId: owner.accountId,
        chatId: owner.chatId,
        clientRequestId: second.clientRequestId,
        status: 'uncertain',
      },
    });

  act(() => restored.result.current.recover());
  await waitFor(() =>
    expect(restored.result.current.data?.clientRequestId).toBe(original.clientRequestId),
  );
  expect(restored.result.current.data?.status).toBe('sent');
  expect(storedSendLedgerRequestIds()).toContain(second.clientRequestId);
  expect(restored.result.current.unresolvedRequestId).toBe(second.clientRequestId);

  act(() => restored.result.current.recover());
  await waitFor(() =>
    expect(restored.result.current.data?.clientRequestId).toBe(second.clientRequestId),
  );
  expect(restored.result.current.data?.status).toBe('uncertain');
  expect(restored.result.current.unresolved).toBe(true);
  expect(axios.get).toHaveBeenCalledTimes(3);
  expect(axios.post).toHaveBeenCalledTimes(2);
});

test('recovering an earlier request keeps the current draft and its cached attempt intact', async () => {
  const hook = mount();
  const original = await hook.start();
  await hook.prove();

  act(() => hook.result.current.sendNew('Second uncertain message'));
  await waitFor(() => expect(hook.result.current.isError).toBe(true));
  const second = await hook.prove();

  act(() => hook.result.current.sendNew('Third current message'));
  await waitFor(() => expect(hook.result.current.isError).toBe(true));
  const current = hook.pending();
  expect(current.clientRequestId).not.toBe(second.clientRequestId);
  await hook.prove();

  jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({
      data: {
        accountId: owner.accountId,
        chatId: owner.chatId,
        clientRequestId: original.clientRequestId,
        status: 'sent',
        providerMessageId: 'provider-message-original',
        acknowledgedAt: '2026-10-17T00:00:00.000Z',
        providerHistory: 'failed',
      },
    })
    .mockResolvedValueOnce({
      data: {
        accountId: owner.accountId,
        chatId: owner.chatId,
        clientRequestId: second.clientRequestId,
        status: 'uncertain',
      },
    })
    .mockResolvedValueOnce({
      data: {
        accountId: owner.accountId,
        chatId: owner.chatId,
        clientRequestId: current.clientRequestId,
        status: 'uncertain',
      },
    });

  act(() => hook.result.current.recover());
  await waitFor(() =>
    expect(hook.result.current.data?.clientRequestId).toBe(original.clientRequestId),
  );
  expect(hook.result.current.data?.status).toBe('sent');
  expect(hook.result.current.acknowledgedInput?.clientRequestId).toBe(original.clientRequestId);
  expect(hook.client.getQueryData(hook.attemptKey)).toEqual(current);

  act(() => hook.result.current.recover());
  await waitFor(() =>
    expect(hook.result.current.data?.clientRequestId).toBe(second.clientRequestId),
  );
  act(() => hook.result.current.recover());
  await waitFor(() =>
    expect(hook.result.current.data?.clientRequestId).toBe(current.clientRequestId),
  );
  expect(hook.result.current.data?.status).toBe('uncertain');
  expect(hook.result.current.canSendNew('Fourth different message')).toBe(true);
});

test('refuses to dispatch when the request ID cannot be persisted', () => {
  const hook = mount();
  const originalStorage = window.localStorage;
  const originalDescriptor = Object.getOwnPropertyDescriptor(window, 'localStorage');
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: originalStorage.getItem.bind(originalStorage),
      removeItem: originalStorage.removeItem.bind(originalStorage),
      setItem: () => {
        throw new Error('STORAGE_UNAVAILABLE');
      },
    },
  });

  let decision!: WhatsAppSendDecision;
  try {
    act(() => {
      decision = hook.result.current.send('Do not send without recovery ID');
    });

    expect(decision).toEqual({ accepted: false, reason: 'WHATSAPP_SEND_REFUSED' });
    expect(axios.post).not.toHaveBeenCalled();
    expect(hook.client.getQueryData(hook.attemptKey)).toBeUndefined();
  } finally {
    if (originalDescriptor) Object.defineProperty(window, 'localStorage', originalDescriptor);
  }
});

test('concurrent tab writes keep independently stored request IDs when writes overlap', async () => {
  const legacyRequestId = '00000000-0000-4000-8000-000000000001';
  const concurrentRequestId = '00000000-0000-4000-8000-000000000002';
  const ledgerKey = legacySendLedgerKey();
  const originalSetItem = Storage.prototype.setItem;
  let injected = false;
  jest.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
    this: Storage,
    key: string,
    value: string,
  ) {
    if (!injected && key.startsWith(ledgerKey)) {
      injected = true;
      originalSetItem.call(
        this,
        ledgerKey,
        JSON.stringify({ version: 1, requestIds: [legacyRequestId] }),
      );
      originalSetItem.call(this, `${ledgerKey}:request:${concurrentRequestId}`, 'pending');
    }
    originalSetItem.call(this, key, value);
  });

  const hook = mount();
  const ownRequest = await hook.start();

  expect(injected).toBe(true);
  expect(new Set(storedSendLedgerRequestIds())).toEqual(
    new Set([legacyRequestId, concurrentRequestId, ownRequest.clientRequestId]),
  );
  expect(storedSendLedgerEntries().every(({ raw }) => !raw?.includes(ownRequest.text))).toBe(true);
});

test('existing v1 request-ID arrays remain recoverable and terminal results suppress legacy entries', async () => {
  const legacyRequestId = '00000000-0000-4000-8000-000000000003';
  const ledgerKey = legacySendLedgerKey();
  const legacyValue = JSON.stringify({ version: 1, requestIds: [legacyRequestId] });
  localStorage.setItem(ledgerKey, legacyValue);

  const hook = mount();
  expect(hook.result.current.unresolved).toBe(true);
  expect(hook.result.current.unresolvedRequestId).toBe(legacyRequestId);
  jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({
      data: {
        accountId: owner.accountId,
        chatId: owner.chatId,
        clientRequestId: legacyRequestId,
        status: 'sent',
        providerMessageId: 'provider-message-legacy',
        acknowledgedAt: '2026-10-17T00:00:00.000Z',
        providerHistory: 'stored',
      },
    })
    .mockResolvedValueOnce({
      data: {
        id: 'provider-message-legacy',
        chatId: owner.chatId,
        timestamp: '2026-10-17T00:00:00.000Z',
        fromMe: true,
      },
    });
  jest.spyOn(axios, 'post').mockImplementation(async (url) => {
    if (String(url).endsWith('/sync'))
      return {
        data: { captured: 1, reconciled: 0, sourceCursor: 1, source: 'local_wacli_store' },
      };
    throw new Error('UNEXPECTED_WHATSAPP_POST');
  });

  act(() => hook.result.current.recover());
  await waitFor(() => expect(hook.result.current.data?.status).toBe('sent'));

  expect(storedSendLedgerRequestIds()).toEqual([]);
  expect(localStorage.getItem(ledgerKey)).toBe(legacyValue);
  expect(localStorage.getItem(`${ledgerKey}:request:${legacyRequestId}`)).toBe('resolved');
});

test('exact GET uncertain proof permits one explicit different-text POST with a fresh UUID and preserves the original', async () => {
  const hook = mount();
  const original = await hook.start();
  await hook.prove();
  expect(axios.get).toHaveBeenCalledWith(
    `/api/auth/leaf/whatsapp/accounts/personal%2Fa/sends/${original.clientRequestId}`,
    expect.any(Object),
  );
  expect(axios.post).toHaveBeenCalledTimes(1);
  expect(hook.client.getQueryData(hook.attemptKey)).toEqual(original);
  expect(hook.client.getQueryData(hook.historyKey)).toBeUndefined();
  act(() => hook.result.current.send('Different message'));
  expect(axios.post).toHaveBeenCalledTimes(1);

  const sendNew = hook.result.current.sendNew;
  act(() => {
    sendNew('Different message');
    sendNew('Another click');
  });
  await waitFor(() => expect(axios.post).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(hook.result.current.isError).toBe(true));
  const next = hook.pending();
  expect(next).toEqual({
    chatId: owner.chatId,
    text: 'Different message',
    clientRequestId: expect.any(String),
  });
  expect(next.clientRequestId).toMatch(/^[0-9a-f-]{36}$/);
  expect(next.clientRequestId).not.toBe(original.clientRequestId);
  expect(axios.post).toHaveBeenLastCalledWith(
    '/api/auth/leaf/whatsapp/accounts/personal%2Fa/send?sendRecovery=prior-request-id-v1',
    JSON.stringify(next),
    expect.any(Object),
  );
  expect(hook.result.current.data).toBeUndefined();
  expect(hook.result.current.unresolved).toBe(true);
  expect(hook.result.current.canSendNew('Another message')).toBe(true);
  expect(hook.client.getQueryData(hook.historyKey)).toEqual([{ input: original }]);
  hook.unmount();
  const remount = mount(owner, hook.client);
  expect(remount.result.current.uncertainHistory).toEqual([{ input: original }]);
  expect(remount.pending()).toEqual(next);
  expect(remount.result.current.canSendNew('Another message')).toBe(true);
  expect(axios.post).toHaveBeenCalledTimes(2);
});

test.each(['OK', 'OK\n', ' OK\n\n ', '', ' \n '])(
  'trim-equivalent or empty draft %j cannot replace a proven uncertain attempt',
  async (text) => {
    const hook = mount();
    const original = await hook.start();
    await hook.prove();
    expect(hook.result.current.canSendNew(text)).toBe(false);
    act(() => hook.result.current.sendNew(text));
    expect(hook.pending()).toEqual(original);
    expect(hook.client.getQueryData(hook.historyKey)).toBeUndefined();
    expect(axios.post).toHaveBeenCalledTimes(1);
  },
);

test('second uncertain attempt cannot replay any earlier uncertain body with a new UUID', async () => {
  const hook = mount();
  const original = await hook.start();
  await hook.prove();
  act(() => hook.result.current.sendNew('Second uncertain message'));
  await waitFor(() => expect(hook.result.current.isError).toBe(true));
  const second = hook.pending();
  await hook.prove();
  for (const text of ['OK', ' OK\n ', 'Second uncertain message\n']) {
    expect(hook.result.current.canSendNew(text)).toBe(false);
    act(() => hook.result.current.sendNew(text));
  }
  expect(hook.pending()).toEqual(second);
  expect(hook.client.getQueryData(hook.historyKey)).toEqual([{ input: original }]);
  expect(axios.post).toHaveBeenCalledTimes(2);
  expect(hook.result.current.canSendNew('Third different message')).toBe(true);
});

test('POST uncertain is not proof, does not auto-retry, and permits a distinct message', async () => {
  jest.spyOn(axios, 'post').mockImplementation(async (_url, body?: unknown) => {
    if (typeof body !== 'string') throw new Error('EXPECTED_SERIALIZED_REQUEST');
    const input = JSON.parse(body) as WhatsAppSendRequest;
    return {
      data: {
        accountId: owner.accountId,
        chatId: owner.chatId,
        clientRequestId: input.clientRequestId,
        status: 'uncertain',
      },
    };
  });
  const hook = mount();
  const original = await hook.start();
  expect(hook.result.current.canSendNew('Different message')).toBe(true);
  expect(hook.result.current.canSendNew('OK')).toBe(false);
  expect(hook.pending()).toEqual(original);
  expect(axios.get).not.toHaveBeenCalled();
  expect(axios.post).toHaveBeenCalledTimes(1);
});

test.each(['dispatching', 'network', 'not-found', 'account', 'chat', 'request', 'shape'])(
  'GET %s cannot authorize replay of the uncertain message',
  async (failure) => {
    const hook = mount();
    const original = await hook.start();
    await hook.prove();
    const pending = deferred<{ data: object }>();
    const saved = hook.result.current;
    jest.spyOn(axios, 'get').mockImplementation(async () => pending.promise);
    act(() => hook.result.current.recover());
    expect(hook.result.current.canSendNew('Different message')).toBe(false);
    expect(saved.canSendNew('Different message')).toBe(false);
    act(() => hook.result.current.sendNew('Different message'));
    expect(hook.pending()).toEqual(original);
    const response = {
      accountId: failure === 'account' ? 'other' : owner.accountId,
      chatId: failure === 'chat' ? 'other' : owner.chatId,
      clientRequestId: failure === 'request' ? crypto.randomUUID() : original.clientRequestId,
      status: failure === 'dispatching' ? 'dispatching' : 'uncertain',
    };
    if (failure === 'network' || failure === 'not-found') {
      const config = { headers: new AxiosHeaders() };
      jest.spyOn(axios, 'get').mockRejectedValue(
        failure === 'network'
          ? new Error('STATUS_NETWORK_FAILURE')
          : new AxiosError('STATUS_NOT_FOUND', 'ERR_BAD_REQUEST', config, undefined, {
              data: {
                success: false,
                write_allowed: false,
                retry_allowed: true,
                error_code: 'WHATSAPP_SEND_NOT_FOUND',
              },
              status: 404,
              statusText: 'Not found',
              headers: new AxiosHeaders(),
              config,
            }),
      );
      await act(async () => pending.resolve({ data: response }));
      await waitFor(() => expect(hook.result.current.isSuccess).toBe(true));
      act(() => hook.result.current.recover());
      await waitFor(() => expect(hook.result.current.isError).toBe(true));
    } else {
      await act(async () =>
        pending.resolve({ data: failure === 'shape' ? { ...response, success: true } : response }),
      );
      await waitFor(() => expect(hook.result.current.isLoading).toBe(false));
    }
    expect(hook.result.current.canSendNew('Different message')).toBe(true);
    expect(hook.result.current.canSendNew('OK')).toBe(false);
    expect(saved.canSendNew('OK')).toBe(false);
    act(() => saved.sendNew('OK'));
    act(() => hook.result.current.sendNew('OK'));
    expect(hook.pending()).toEqual(original);
    expect(hook.client.getQueryData(hook.historyKey)).toBeUndefined();
    expect(axios.post).toHaveBeenCalledTimes(1);
  },
);

test.each(['manualSend', 'connections', 'unlinked'])(
  'fresh-message action requires %s availability even with GET proof',
  async (condition) => {
    const hook = mount();
    const original = await hook.start();
    await hook.prove();
    act(() => {
      if (condition === 'unlinked')
        hook.client.setQueryData(hook.connectionKey, { verifiedConnected: false });
      else
        hook.client.setQueryData(hook.featureKey, {
          connections: condition !== 'connections',
          manualSend: condition !== 'manualSend',
        });
    });
    expect(hook.result.current.canSendNew('Different message')).toBe(false);
    act(() => hook.result.current.sendNew('Different message'));
    expect(hook.pending()).toEqual(original);
    expect(axios.post).toHaveBeenCalledTimes(1);
  },
);

test.each(['accountId', 'chatId', 'userId'] as const)(
  'changing %s retires saved actions and prevents cross-scope proof/history',
  async (field) => {
    const hook = mount();
    const original = await hook.start();
    await hook.prove();
    const saved = hook.result.current;
    hook.rerender({ ...owner, [field]: 'other' });
    expect(hook.result.current.data).toBeUndefined();
    expect(hook.result.current.canSendNew('Different message')).toBe(field === 'chatId');
    expect(hook.result.current.uncertainHistory).toEqual([]);
    expect(saved.canSendNew('Different message')).toBe(false);
    expect(() => saved.sendNew('Different message')).toThrow('WHATSAPP_SEND_RETIRED');
    expect(hook.pending()).toEqual(original);
    expect(axios.post).toHaveBeenCalledTimes(1);
  },
);

test.each(['chat', 'logout'])('late GET after %s cannot authorize a new send', async (change) => {
  const hook = mount();
  const original = await hook.start();
  const pending = deferred<{ data: object }>();
  jest.spyOn(axios, 'get').mockReturnValue(pending.promise);
  act(() => hook.result.current.recover());
  if (change === 'chat') hook.rerender({ ...owner, chatId: 'other' });
  else act(() => lockActiveLeafSession());
  await act(async () =>
    pending.resolve({
      data: {
        accountId: owner.accountId,
        chatId: owner.chatId,
        clientRequestId: original.clientRequestId,
        status: 'uncertain',
      },
    }),
  );
  await waitFor(() => expect(hook.result.current.isLoading).toBe(false));
  expect(hook.result.current.data).toBeUndefined();
  expect(hook.result.current.canSendNew('Different message')).toBe(change === 'chat');
  expect(hook.result.current.uncertainHistory).toEqual([]);
  expect(axios.post).toHaveBeenCalledTimes(1);
});

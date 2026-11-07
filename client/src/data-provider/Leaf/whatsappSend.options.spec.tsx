import { createHash, webcrypto } from 'node:crypto';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { WhatsAppSendRequest } from '../../../../packages/data-provider/src/whatsappSend';
import type { WhatsAppSendDecision } from './whatsappSend';
import { beginLeafSession, captureLeafSession, lockActiveLeafSession } from './session';
import { useWhatsAppForwardPreview, useWhatsAppSend } from './whatsappSend';
import { openWhatsAppHttp } from './whatsappUpload.fixture';
import { useWhatsAppUpload } from './whatsappUpload';

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
const owner = { userId: 'send-options-owner', accountId: 'personal/a', chatId: 'room/a@g.us' };
const options = {
  replyTo: { messageId: 'source/a', senderId: 'member/a' },
  mentions: ['member/b', 'member/a'],
};
const uploadOptions = { replyTo: options.replyTo, attachment: { uploadId: 'upload/a' } };
let fixture: Awaited<ReturnType<typeof openWhatsAppHttp>>;
const inputs: WhatsAppSendRequest[] = [];
let rejectCode: string | undefined;
let recoverMissing = false;
let recoverStored = false;
let uploadCount = 0;
const forwardMessage = {
  id: 'source/forward',
  chatId: 'source/chat@g.us',
  timestamp: '2026-10-08T00:00:00Z',
  fromMe: false,
  text: 'Authoritative forward version A',
};
let forwardFingerprint = 'a'.repeat(64);

function storedSendLedgerRequestIds() {
  const keyPrefix = `leaf:whatsapp:send-ledger:v1:${[owner.userId, owner.accountId, owner.chatId]
    .map(encodeURIComponent)
    .join(':')}:request:`;
  return Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index))
    .filter((key): key is string => key?.startsWith(keyPrefix) ?? false)
    .map((key) => key.slice(keyPrefix.length));
}

beforeEach(() => {
  localStorage.clear();
  beginLeafSession(owner.userId);
  inputs.length = 0;
  rejectCode = undefined;
  recoverMissing = false;
  recoverStored = false;
  uploadCount = 0;
  forwardFingerprint = 'a'.repeat(64);
});
afterEach(async () => {
  cleanup();
  lockActiveLeafSession();
  await fixture?.close();
  localStorage.clear();
});
async function mount(cached?: WhatsAppSendRequest) {
  fixture = await openWhatsAppHttp((call, response) => {
    if (call.method === 'GET' && call.path.includes('/forward-preview?')) {
      response.end(
        JSON.stringify({
          accountId: owner.accountId,
          message: forwardMessage,
          previewFingerprint: forwardFingerprint,
        }),
      );
      return;
    }
    if (call.path.endsWith('/uploads')) {
      const bytes = call.body.match(
        /name="file"; filename="payload"\r\nContent-Type: [^\r\n]+\r\n\r\n([\s\S]*?)\r\n--/,
      )![1];
      const filename = JSON.parse(call.body.match(/name="filenameUTF8"\r\n\r\n([^\r\n]+)/)![1]);
      response.end(
        JSON.stringify({
          uploadId: `upload/${String.fromCharCode(97 + uploadCount++)}`,
          chatId: owner.chatId,
          filename,
          mimeType: 'text/plain',
          byteLength: Buffer.byteLength(bytes),
          sha256: createHash('sha256').update(bytes).digest('hex'),
          expiresAt: '2099-01-01T00:00:00Z',
        }),
      );
      return;
    }
    if (call.path.endsWith('/sync')) {
      response.end(
        JSON.stringify({
          captured: 0,
          reconciled: 0,
          sourceCursor: 1,
          source: 'local_wacli_store',
        }),
      );
      return;
    }
    if (call.method === 'GET' && call.path.endsWith('/messages/synthetic-stored-receipt')) {
      response.end(
        JSON.stringify({
          id: 'synthetic-stored-receipt',
          chatId: owner.chatId,
          timestamp: '2026-10-08T00:00:00Z',
          fromMe: true,
          text: 'forwarded message',
        }),
      );
      return;
    }
    if (call.method === 'POST') {
      inputs.push(JSON.parse(call.body) as WhatsAppSendRequest);
      response.statusCode = rejectCode ? 400 : 503;
      let result: object = { error_code: 'ACK_UNKNOWN' };
      if (rejectCode)
        result = {
          success: false,
          write_allowed: false,
          ...(rejectCode === 'WHATSAPP_FAILED_RETRY_UNAVAILABLE'
            ? { not_dispatched: true }
            : { retry_allowed: true }),
          error_code: rejectCode,
          manual_review_required: false,
        };
      response.end(JSON.stringify(result));
      return;
    }
    if (recoverMissing) {
      response.statusCode = 404;
      response.end(
        JSON.stringify({
          success: false,
          write_allowed: false,
          error_code: 'WHATSAPP_SEND_NOT_FOUND',
        }),
      );
      return;
    }
    const input = inputs[inputs.length - 1] ?? cached;
    if (!input) throw new Error('TEST_STATUS_REQUIRES_OBSERVED_OR_CACHED_ATTEMPT');
    response.end(
      JSON.stringify({
        accountId: owner.accountId,
        chatId: owner.chatId,
        clientRequestId: input.clientRequestId,
        ...(recoverStored
          ? {
              status: 'sent',
              providerMessageId: 'synthetic-stored-receipt',
              acknowledgedAt: '2026-10-08T00:00:00Z',
              providerHistory: 'stored',
            }
          : { status: 'uncertain' }),
      }),
    );
  });
  const generation = captureLeafSession(owner.userId).generation;
  if (cached)
    fixture.client.setQueryData(
      ['leaf-whatsapp', owner.userId, generation, owner.accountId, 'manual-send', owner.chatId],
      cached,
    );
  fixture.client.setQueryData(['leaf-whatsapp', owner.userId, generation, undefined, 'features'], {
    connections: true,
    manualSend: true,
  });
  fixture.client.setQueryData(
    ['leaf-whatsapp', owner.userId, generation, owner.accountId, 'connection'],
    { verifiedConnected: true },
  );
  return renderHook(({ userId, accountId, chatId }) => useWhatsAppSend(userId, accountId, chatId), {
    initialProps: owner,
    wrapper: fixture.wrapper,
  });
}

test('a stale failed-message retry clears its own ledger and permits a different new message', async () => {
  rejectCode = 'WHATSAPP_FAILED_RETRY_UNAVAILABLE';
  const hook = await mount();
  const failure = {
    clientRequestId: '32b02225-3420-49e5-bc71-191846926db4',
    chatId: owner.chatId,
    text: 'old failure',
    hasAttachment: false,
    retryPending: false,
    rejectedAt: '2026-11-07T01:00:00.000Z',
  };
  act(() => expect(hook.result.current.retrySaved(failure).accepted).toBe(true));
  await waitFor(() => expect(inputs).toHaveLength(1));
  await waitFor(() => expect(storedSendLedgerRequestIds()).toEqual([]));
  expect(inputs[0].retryOfRequestId).toBe(failure.clientRequestId);
  act(() => expect(hook.result.current.send('different message').accepted).toBe(true));
  await waitFor(() => expect(inputs).toHaveLength(2));
  expect(inputs[1].text).toBe('different message');
});

test.each([
  'WHATSAPP_CONNECTION_NOT_READY',
  'WHATSAPP_CONNECTION_STOPPED',
  'WHATSAPP_SEND_NOT_CONNECTED',
  'WHATSAPP_SEND_REJECTED',
])('confirmed pre-dispatch %s never blocks the next message', async (code) => {
  rejectCode = code;
  const hook = await mount();
  act(() => expect(hook.result.current.send('first').accepted).toBe(true));
  await waitFor(() => expect(inputs).toHaveLength(1));
  await waitFor(() => expect(storedSendLedgerRequestIds()).toEqual([]));
  expect(hook.result.current.rejectedHistory).toHaveLength(1);
  act(() => expect(hook.result.current.send('different message').accepted).toBe(true));
  await waitFor(() => expect(inputs).toHaveLength(2));
});

test('a failed forward can be retried while a different text send is unconfirmed', async () => {
  const hook = await mount();
  act(() => hook.result.current.send('different unresolved text'));
  await waitFor(() => expect(hook.result.current.isError).toBe(true));
  const failure = {
    clientRequestId: '72b02225-3420-49e5-bc71-191846926db4',
    chatId: owner.chatId,
    text: '',
    hasAttachment: false,
    retryPending: false,
    rejectedAt: '2026-11-07T01:00:00.000Z',
    forward: {
      chatId: 'source/chat@g.us',
      messageId: 'forward-1',
      confirmed: true as const,
      previewFingerprint: 'a'.repeat(64),
    },
  };
  act(() => expect(hook.result.current.retrySaved(failure).accepted).toBe(true));
  await waitFor(() => expect(inputs).toHaveLength(2));
  expect(inputs[1]).toMatchObject({
    retryOfRequestId: failure.clientRequestId,
    forward: failure.forward,
  });
});

test('a failed forward cannot retry while the same source has an unconfirmed send', async () => {
  const hook = await mount();
  const forward = {
    chatId: 'source/chat@g.us',
    messageId: 'forward-1',
    confirmed: true as const,
    previewFingerprint: 'a'.repeat(64),
  };
  act(() => hook.result.current.send('', { forward }));
  await waitFor(() => expect(hook.result.current.isError).toBe(true));
  const failure = {
    clientRequestId: '82b02225-3420-49e5-bc71-191846926db4',
    chatId: owner.chatId,
    text: '',
    hasAttachment: false,
    retryPending: false,
    rejectedAt: '2026-11-07T01:00:00.000Z',
    forward,
  };
  act(() => expect(hook.result.current.retrySaved(failure).accepted).toBe(false));
  expect(inputs).toHaveLength(1);
});

async function stage(bytes: string, filename = 'source.txt') {
  const upload = renderHook(() => useWhatsAppUpload(owner.userId, owner.accountId, owner.chatId), {
    wrapper: fixture.wrapper,
  });
  let receipt!: Awaited<ReturnType<typeof upload.result.current.upload>>;
  await act(async () => {
    receipt = await upload.result.current.upload(
      new File([bytes], filename, { type: 'text/plain' }),
    );
  });
  upload.unmount();
  return receipt;
}

test('attachment-only send preserves actual reply/upload and same-content proof never resends automatically', async () => {
  const hook = await mount();
  act(() => hook.result.current.send('', uploadOptions));
  await waitFor(() => expect(hook.result.current.isError).toBe(true));
  expect(inputs).toHaveLength(1);
  expect(inputs[0]).toMatchObject({ text: '', chatId: owner.chatId, ...uploadOptions });
  act(() =>
    hook.result.current.sendNew('', { ...uploadOptions, attachment: { uploadId: 'upload/b' } }),
  );
  expect(inputs).toHaveLength(1);
  act(() => hook.result.current.recover());
  await waitFor(() => expect(hook.result.current.data?.status).toBe('uncertain'));
  expect(hook.result.current.canSendNew('  ', uploadOptions)).toBe(false);
  act(() => hook.result.current.sendNew('', uploadOptions));
  expect(inputs).toHaveLength(1);
  expect(fixture.calls.map((call) => call.method)).toEqual(['POST', 'GET']);
});

test.each([
  {
    original: options,
    next: { ...options, replyTo: { messageId: 'other', senderId: 'member/a' } },
  },
  { original: options, next: { ...options, mentions: ['member/a'] } },
  { original: uploadOptions, next: { ...uploadOptions, attachment: { uploadId: 'upload/b' } } },
])(
  'an explicit different option needs exact GET proof and blocks older option replay %#',
  async ({ original, next }) => {
    const hook = await mount();
    if ('attachment' in original) {
      await stage('first verified bytes');
      await stage('different verified bytes');
    }
    act(() => hook.result.current.send('caption', original));
    await waitFor(() => expect(hook.result.current.isError).toBe(true));
    act(() => hook.result.current.recover());
    await waitFor(() => expect(hook.result.current.canSendNew('caption', next)).toBe(true));
    const old = inputs[0];
    const saved = hook.result.current.sendNew;
    act(() => {
      saved('caption', next);
      saved('caption', next);
    });
    await waitFor(() => expect(inputs).toHaveLength(2));
    await waitFor(() => expect(hook.result.current.isError).toBe(true));
    expect(inputs[1]).toMatchObject(next);
    expect(inputs[1].clientRequestId).not.toBe(old.clientRequestId);
    expect(hook.result.current.uncertainHistory[0].input).toMatchObject(old);
    act(() => hook.result.current.recover());
    await waitFor(() => expect(hook.result.current.data?.status).toBe('uncertain'));
    expect(hook.result.current.canSendNew(' caption ', original)).toBe(false);
    expect(hook.result.current.canSendNew('caption', next)).toBe(false);
  },
);

test('empty/invalid option identity fails closed; saved option handler retires across chat changes', async () => {
  const hook = await mount();
  const decisions: WhatsAppSendDecision[] = [];
  act(() => {
    decisions.push(hook.result.current.send(''));
    decisions.push(hook.result.current.send('caption', { attachment: { uploadId: '' } }));
    decisions.push(hook.result.current.send('caption', { replyTo: { messageId: '' } }));
    decisions.push(hook.result.current.send('caption', { mentions: ['a', 'a'] }));
    decisions.push(
      hook.result.current.send('caption', { ...uploadOptions, mentions: options.mentions }),
    );
  });
  expect(decisions).toEqual(Array(5).fill({ accepted: false, reason: 'WHATSAPP_SEND_REFUSED' }));
  expect(fixture.calls).toEqual([]);
  expect(hook.result.current).not.toHaveProperty('mutate');
  expect(hook.result.current).not.toHaveProperty('mutateAsync');
  const saved = hook.result.current.send;
  hook.rerender({ ...owner, chatId: 'other' });
  expect(() => saved('', options)).toThrow('WHATSAPP_SEND_RETIRED');
  expect(fixture.calls).toEqual([]);
});

test('approved reply identity is carried intact to the server send request', async () => {
  const hook = await mount();
  const approvedReply = {
    approvalId: '2f22be45-7f50-42fb-95de-4ab21b6398d1',
    conversationId: 'conversation-1',
    assistantMessageId: 'answer-1',
  };
  act(() => {
    expect(hook.result.current.send('Approved response', { approvedReply }).accepted).toBe(true);
  });
  await waitFor(() => expect(inputs).toHaveLength(1));
  expect(inputs[0].approvedReply).toEqual(approvedReply);
});

test('mention order and trim-equivalent text cannot bypass the same-content proof', async () => {
  const hook = await mount();
  act(() => hook.result.current.send('caption', options));
  await waitFor(() => expect(hook.result.current.isError).toBe(true));
  act(() => hook.result.current.recover());
  await waitFor(() => expect(hook.result.current.data?.status).toBe('uncertain'));
  const reordered = { ...options, mentions: [...options.mentions].reverse() };
  expect(hook.result.current.canSendNew(' caption ', reordered)).toBe(false);
  act(() => hook.result.current.sendNew(' caption ', reordered));
  expect(inputs).toHaveLength(1);
});

test.each([
  'WHATSAPP_REPLY_NOT_FOUND',
  'WHATSAPP_REPLY_SOURCE_INVALID',
  'WHATSAPP_REPLY_SENDER_MISMATCH',
  'WHATSAPP_MENTION_NOT_MEMBER',
  'WHATSAPP_MENTION_TEXT_MISSING',
  'WHATSAPP_SOURCE_OWNERSHIP_INVALID',
  'WHATSAPP_GROUP_ID_INVALID',
  'WHATSAPP_GROUP_NOT_FOUND',
  'WHATSAPP_GROUP_SOURCE_INVALID',
  'WHATSAPP_SOURCE_UNAVAILABLE',
  'WHATSAPP_SOURCE_READ_FAILED',
  'WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED',
])(
  'explicit backend predispatch proof %s allows only a new explicit corrected send',
  async (code) => {
    rejectCode = code;
    const hook = await mount();
    act(() => hook.result.current.send('original quote', options));
    await waitFor(() => expect(hook.result.current.isError).toBe(true));
    expect(hook.result.current.unresolved).toBe(false);
    expect(inputs).toHaveLength(1);
    const first = inputs[0];
    rejectCode = undefined;
    act(() =>
      hook.result.current.send('corrected quote', { replyTo: { messageId: 'correct-source' } }),
    );
    await waitFor(() => expect(inputs).toHaveLength(2));
    expect(inputs[1].clientRequestId).not.toBe(first.clientRequestId);
    expect(inputs[1].replyTo?.messageId).toBe('correct-source');
  },
);

test('unknown outcome blocks the same message but allows a different new message', async () => {
  rejectCode = 'WHATSAPP_UNKNOWN_VALIDATION';
  const hook = await mount();
  act(() => hook.result.current.send('unknown', options));
  await waitFor(() => expect(hook.result.current.isError).toBe(true));
  expect(hook.result.current.unresolved).toBe(true);
  recoverMissing = true;
  act(() => hook.result.current.recover());
  await waitFor(() => expect(hook.result.current.errorCode).toBe('WHATSAPP_SEND_NOT_FOUND'));
  expect(hook.result.current.canSendNew('unknown', options)).toBe(false);
  expect(hook.result.current.canSendNew('corrected', options)).toBe(true);
  act(() => hook.result.current.sendNew('corrected', options));
  await waitFor(() => expect(inputs).toHaveLength(2));
  expect(inputs[1].text).toBe('corrected');
});

test('verified identical bytes with a new receipt cannot bypass uncertainty; different bytes need explicit new send', async () => {
  const hook = await mount();
  const first = await stage('same file bytes');
  const firstOptions = { attachment: { uploadId: first.uploadId } };
  act(() => hook.result.current.send('', firstOptions));
  await waitFor(() => expect(hook.result.current.isError).toBe(true));
  const same = await stage('same file bytes', 'renamed.txt');
  const sameOptions = { attachment: { uploadId: same.uploadId } };
  expect(hook.result.current.canSendNew('', sameOptions)).toBe(false);
  act(() => hook.result.current.recover());
  await waitFor(() => expect(hook.result.current.data?.status).toBe('uncertain'));
  expect(same.uploadId).not.toBe(first.uploadId);
  expect(same.sha256).toBe(first.sha256);
  expect(hook.result.current.canSendNew('', sameOptions)).toBe(false);
  act(() => hook.result.current.sendNew('', sameOptions));
  expect(inputs).toHaveLength(1);
  expect(
    hook.result.current.canSendNew('', { attachment: { uploadId: 'unverified-receipt' } }),
  ).toBe(false);
  const different = await stage('other file bytes');
  const next = { attachment: { uploadId: different.uploadId } };
  expect(different.sha256).not.toBe(first.sha256);
  expect(hook.result.current.canSendNew('', next)).toBe(true);
  expect(inputs).toHaveLength(1);
  act(() => hook.result.current.sendNew('', next));
  await waitFor(() => expect(inputs).toHaveLength(2));
  expect(inputs[1].attachment).toEqual(next.attachment);
  expect(inputs[0]).not.toHaveProperty('attachmentProof');
  expect(inputs[1]).not.toHaveProperty('attachmentProof');
  expect(hook.result.current.uncertainHistory[0].input).toHaveProperty('attachmentProof', {
    sha256: first.sha256,
    byteLength: first.byteLength,
  });
  await waitFor(() => expect(hook.result.current.isError).toBe(true));
  act(() => hook.result.current.recover());
  await waitFor(() => expect(hook.result.current.data?.status).toBe('uncertain'));
  expect(hook.result.current.canSendNew('', sameOptions)).toBe(false);
});

test('legacy attachment attempt without verified content proof cannot unlock a new attachment', async () => {
  const hook = await mount();
  act(() => hook.result.current.send('', uploadOptions));
  await waitFor(() => expect(hook.result.current.isError).toBe(true));
  act(() => hook.result.current.recover());
  await waitFor(() => expect(hook.result.current.data?.status).toBe('uncertain'));
  const verified = await stage('different bytes');
  expect(hook.result.current.canSendNew('A separate text message')).toBe(true);
  expect(hook.result.current.canSendNew('', { attachment: { uploadId: verified.uploadId } })).toBe(
    false,
  );
  expect(inputs).toHaveLength(1);
});

test('predispatch rejection of a new draft cannot reopen an older uncertain body through send()', async () => {
  const hook = await mount();
  act(() => hook.result.current.send('older uncertain body', options));
  await waitFor(() => expect(hook.result.current.isError).toBe(true));
  act(() => hook.result.current.recover());
  await waitFor(() => expect(hook.result.current.data?.status).toBe('uncertain'));
  rejectCode = 'WHATSAPP_REPLY_NOT_FOUND';
  act(() => hook.result.current.sendNew('new quote draft', { replyTo: { messageId: 'missing' } }));
  await waitFor(() => expect(inputs).toHaveLength(2));
  await waitFor(() => expect(hook.result.current.unresolved).toBe(true));
  expect(hook.result.current.unresolvedRequestId).toBe(inputs[0].clientRequestId);
  const storedRequestIds = storedSendLedgerRequestIds();
  expect(storedRequestIds).toContain(inputs[0].clientRequestId);
  expect(storedRequestIds).not.toContain(inputs[1].clientRequestId);
  act(() => hook.result.current.send('older uncertain body', options));
  expect(inputs).toHaveLength(2);
  rejectCode = undefined;
  act(() =>
    hook.result.current.send('corrected new draft', { replyTo: { messageId: 'correct-source' } }),
  );
  await waitFor(() => expect(inputs).toHaveLength(3));
});

test('cached attempt swapping upload receipts cannot satisfy the original exact recovery proof', async () => {
  const hook = await mount();
  const first = await stage('identical bytes');
  const duplicate = await stage('identical bytes');
  act(() => hook.result.current.send('', { attachment: { uploadId: first.uploadId } }));
  await waitFor(() => expect(hook.result.current.isError).toBe(true));
  act(() => hook.result.current.recover());
  await waitFor(() => expect(hook.result.current.data?.status).toBe('uncertain'));
  const different = await stage('different bytes');
  const generation = captureLeafSession(owner.userId).generation;
  const key = [
    'leaf-whatsapp',
    owner.userId,
    generation,
    owner.accountId,
    'manual-send',
    owner.chatId,
  ];
  const current = fixture.client.getQueryData<WhatsAppSendRequest>(key)!;
  fixture.client.setQueryData(key, { ...current, attachment: { uploadId: duplicate.uploadId } });
  expect(hook.result.current.canSendNew('A separate text message')).toBe(true);
  expect(hook.result.current.canSendNew('', { attachment: { uploadId: different.uploadId } })).toBe(
    false,
  );
  act(() => hook.result.current.sendNew('', { attachment: { uploadId: different.uploadId } }));
  expect(inputs).toHaveLength(1);
});

test.each([undefined, null, '', 'A'.repeat(64), 'a'.repeat(63), 'g'.repeat(64)])(
  'forward with invalid or missing fingerprint %s never writes',
  async (fingerprint) => {
    const hook = await mount();
    const forward = {
      chatId: forwardMessage.chatId,
      messageId: forwardMessage.id,
      confirmed: true as const,
      previewFingerprint: forwardFingerprint,
    };
    if (fingerprint === undefined) Reflect.deleteProperty(forward, 'previewFingerprint');
    else Reflect.set(forward, 'previewFingerprint', fingerprint);
    act(() => hook.result.current.send('', { forward }));
    expect(fixture.calls).toEqual([]);
    expect(inputs).toEqual([]);
  },
);

test('actual preview hook freezes evidence, uncertain status recovery retains original fingerprint and cannot resend a new version', async () => {
  const send = await mount();
  const preview = renderHook(
    () =>
      useWhatsAppForwardPreview(
        owner.userId,
        owner.accountId,
        forwardMessage.chatId,
        forwardMessage.id,
      ),
    { wrapper: fixture.wrapper },
  );
  await waitFor(() => expect(preview.result.current.data?.previewFingerprint).toBe('a'.repeat(64)));
  const original = preview.result.current.source();
  act(() => send.result.current.send('', { forward: original }));
  await waitFor(() => expect(send.result.current.isError).toBe(true));
  forwardFingerprint = 'b'.repeat(64);
  await act(async () => {
    await fixture.client.invalidateQueries(['leaf-whatsapp', owner.userId]);
    await fixture.client.refetchQueries(['leaf-whatsapp', owner.userId]);
  });
  expect(preview.result.current.source()).toEqual(original);
  act(() => send.result.current.recover());
  await waitFor(() => expect(send.result.current.data?.status).toBe('uncertain'));
  const generation = captureLeafSession(owner.userId).generation;
  expect(
    fixture.client.getQueryData<WhatsAppSendRequest>([
      'leaf-whatsapp',
      owner.userId,
      generation,
      owner.accountId,
      'manual-send',
      owner.chatId,
    ])?.forward,
  ).toEqual(original);
  const changed = { ...original, previewFingerprint: forwardFingerprint };
  expect(send.result.current.canSendNew('', { forward: changed })).toBe(false);
  act(() => {
    send.result.current.send('', { forward: changed });
    send.result.current.sendNew('', { forward: changed });
  });
  expect(inputs).toHaveLength(1);
  expect(inputs[0].forward).toEqual(original);
  expect(fixture.calls.map((call) => call.method)).toEqual(['GET', 'POST', 'GET']);
});

test('explicit preview retry and cancellation synchronously retire saved confirmation and retry callbacks', async () => {
  await mount();
  const preview = renderHook(
    () =>
      useWhatsAppForwardPreview(
        owner.userId,
        owner.accountId,
        forwardMessage.chatId,
        forwardMessage.id,
      ),
    { wrapper: fixture.wrapper },
  );
  await waitFor(() => expect(preview.result.current.data).toBeDefined());
  const firstPreview = preview.result.current.data;
  const savedSource = preview.result.current.source;
  const staleBlock = preview.result.current.block;
  act(() => staleBlock(forwardFingerprint));
  act(() => preview.result.current.retry());
  act(() => staleBlock(forwardFingerprint));
  expect(() => savedSource()).toThrow('WHATSAPP_FORWARD_PREVIEW_REQUIRED');
  await waitFor(() => {
    expect(preview.result.current.data).toBeDefined();
    expect(preview.result.current.data).not.toBe(firstPreview);
  });
  act(() => staleBlock(forwardFingerprint));
  expect(preview.result.current.source().previewFingerprint).toBe(forwardFingerprint);
  const currentSource = preview.result.current.source;
  const savedRetry = preview.result.current.retry;
  act(() => preview.result.current.retire());
  expect(() => currentSource()).toThrow('WHATSAPP_FORWARD_PREVIEW_RETIRED');
  expect(() => savedRetry()).toThrow('WHATSAPP_FORWARD_PREVIEW_RETIRED');
  expect(inputs).toEqual([]);
});

test('same uncertain source cannot bypass history by changing only its fingerprint', async () => {
  const hook = await mount();
  const generation = captureLeafSession(owner.userId).generation;
  const forward = {
    chatId: forwardMessage.chatId,
    messageId: forwardMessage.id,
    confirmed: true as const,
    previewFingerprint: 'a'.repeat(64),
  };
  const input: WhatsAppSendRequest = {
    chatId: owner.chatId,
    text: '',
    clientRequestId: webcrypto.randomUUID(),
    forward,
  };
  fixture.client.setQueryData(
    [
      'leaf-whatsapp',
      owner.userId,
      generation,
      owner.accountId,
      'manual-send',
      owner.chatId,
      'uncertain-history',
    ],
    [
      {
        input,
        result: {
          accountId: owner.accountId,
          chatId: owner.chatId,
          clientRequestId: input.clientRequestId,
          status: 'uncertain',
        },
      },
    ],
  );
  act(() => hook.result.current.send('', { forward }));
  expect(inputs).toEqual([]);
  act(() =>
    hook.result.current.send('', { forward: { ...forward, previewFingerprint: 'b'.repeat(64) } }),
  );
  expect(inputs).toEqual([]);
  expect(fixture.calls).toEqual([]);
});

test('legacy forward blocks the same source while allowing different text', async () => {
  const forward = {
    chatId: forwardMessage.chatId,
    messageId: forwardMessage.id,
    confirmed: true as const,
    previewFingerprint: forwardFingerprint,
  };
  Reflect.deleteProperty(forward, 'previewFingerprint');
  const cached: WhatsAppSendRequest = {
    chatId: owner.chatId,
    text: '',
    clientRequestId: webcrypto.randomUUID(),
    forward,
  };
  const hook = await mount(cached);
  expect(hook.result.current.unresolved).toBe(true);
  act(() => {
    hook.result.current.send('', { forward });
    hook.result.current.send('', { forward: { ...forward, previewFingerprint: 'b'.repeat(64) } });
    hook.result.current.recover();
  });
  await waitFor(() => expect(hook.result.current.data?.status).toBe('uncertain'));
  expect(fixture.calls).toEqual([
    expect.objectContaining({
      method: 'GET',
      path: `/api/auth/leaf/whatsapp/accounts/${encodeURIComponent(owner.accountId)}/sends/${encodeURIComponent(cached.clientRequestId)}`,
    }),
  ]);
  expect(hook.result.current.canSendNew('different text')).toBe(true);
  expect(
    hook.result.current.canSendNew('', {
      forward: { ...forward, previewFingerprint: 'b'.repeat(64) },
    }),
  ).toBe(false);
  act(() => {
    hook.result.current.send('', { forward: { ...forward, previewFingerprint: 'b'.repeat(64) } });
  });
  expect(inputs).toEqual([]);
  const generation = captureLeafSession(owner.userId).generation;
  expect(
    fixture.client.getQueryData([
      'leaf-whatsapp',
      owner.userId,
      generation,
      owner.accountId,
      'manual-send',
      owner.chatId,
    ]),
  ).toEqual(cached);
  act(() => hook.result.current.sendNew('different text'));
  await waitFor(() => expect(inputs).toHaveLength(1));
  expect(inputs[0].text).toBe('different text');
});

test.each([false, true])(
  'recovered stored forward preserves receipt and syncs only with verified version: %s',
  async (versionVerified) => {
    const forward = {
      chatId: forwardMessage.chatId,
      messageId: forwardMessage.id,
      confirmed: true as const,
      previewFingerprint: forwardFingerprint,
    };
    if (!versionVerified) Reflect.deleteProperty(forward, 'previewFingerprint');
    const cached: WhatsAppSendRequest = {
      chatId: owner.chatId,
      text: '',
      clientRequestId: webcrypto.randomUUID(),
      forward,
    };
    const hook = await mount(cached);
    recoverStored = true;
    act(() => hook.result.current.recover());
    await waitFor(() => expect(hook.result.current.isSuccess).toBe(true));
    expect(hook.result.current.data).toMatchObject({
      status: 'sent',
      clientRequestId: cached.clientRequestId,
      providerMessageId: 'synthetic-stored-receipt',
      providerHistory: 'stored',
    });
    expect(
      fixture.calls
        .filter(({ path }) => path.includes('/sends/') || path.endsWith('/sync'))
        .map(({ method }) => method),
    ).toEqual(versionVerified ? ['GET', 'POST'] : ['GET']);
    expect(fixture.calls[0].path).toBe(
      `/api/auth/leaf/whatsapp/accounts/${encodeURIComponent(owner.accountId)}/sends/${cached.clientRequestId}`,
    );
    if (versionVerified) expect(fixture.calls[1].path.endsWith('/sync')).toBe(true);
    expect(inputs).toEqual([]);
    expect(hook.result.current.archiveError).toBeUndefined();
    const generation = captureLeafSession(owner.userId).generation;
    expect(
      fixture.client.getQueryData([
        'leaf-whatsapp',
        owner.userId,
        generation,
        owner.accountId,
        'manual-send',
        owner.chatId,
      ]),
    ).toBeUndefined();
  },
);

test('a damaged historical identity does not automatically send a different operation', async () => {
  const hook = await mount();
  act(() => hook.result.current.send('first valid operation'));
  await waitFor(() => expect(hook.result.current.isError).toBe(true));
  act(() => hook.result.current.recover());
  await waitFor(() => expect(hook.result.current.data?.status).toBe('uncertain'));
  const generation = captureLeafSession(owner.userId).generation;
  const input = { ...inputs[0], text: '' };
  fixture.client.setQueryData(
    [
      'leaf-whatsapp',
      owner.userId,
      generation,
      owner.accountId,
      'manual-send',
      owner.chatId,
      'uncertain-history',
    ],
    [
      {
        input,
        result: {
          accountId: owner.accountId,
          chatId: owner.chatId,
          clientRequestId: input.clientRequestId,
          status: 'uncertain',
        },
      },
    ],
  );
  expect(inputs).toHaveLength(1);
  expect(hook.result.current.canSendNew('different valid operation')).toBe(true);
  act(() => hook.result.current.sendNew('different valid operation'));
  await waitFor(() => expect(inputs).toHaveLength(2));
  expect(inputs[1].text).toBe('different valid operation');
});

test('an invalid cached identity does not cause an automatic resend', async () => {
  const cached: WhatsAppSendRequest = {
    chatId: owner.chatId,
    text: '',
    clientRequestId: webcrypto.randomUUID(),
  };
  const hook = await mount(cached);
  act(() => hook.result.current.recover());
  await waitFor(() => expect(hook.result.current.data?.status).toBe('uncertain'));
  expect(inputs).toEqual([]);
  expect(fixture.calls.map((call) => call.method)).toEqual(['GET']);
  expect(hook.result.current.canSendNew('valid new text')).toBe(true);
  act(() => hook.result.current.sendNew('valid new text'));
  await waitFor(() => expect(inputs).toHaveLength(1));
  expect(inputs[0].text).toBe('valid new text');
});

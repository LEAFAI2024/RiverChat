import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ServerResponse } from 'node:http';
import type { WhatsAppUploadResult } from '../../../../packages/data-provider/src/whatsappSend';
import { beginLeafSession, lockActiveLeafSession } from './session';
import { openWhatsAppHttp } from './whatsappUpload.fixture';
import { useWhatsAppUpload } from './whatsappUpload';

const owner = { userId: 'upload-test-owner', accountId: 'personal/a', chatId: 'room/a@g.us' };
const file = new File(['source bytes'], 'source.txt', { type: 'text/plain' });
const result = {
  uploadId: 'test-upload',
  chatId: owner.chatId,
  filename: file.name,
  mimeType: file.type,
  byteLength: file.size,
  sha256: 'a'.repeat(64),
  expiresAt: '2099-01-01T00:00:00Z',
};
let fixture: Awaited<ReturnType<typeof openWhatsAppHttp>>;
beforeEach(() => beginLeafSession(owner.userId));
afterEach(async () => {
  cleanup();
  lockActiveLeafSession();
  await fixture?.close();
});

test('selection/mount does not upload; explicit upload uses actual multipart file/chat and returns validated metadata', async () => {
  fixture = await openWhatsAppHttp((_call, response) => response.end(JSON.stringify(result)));
  const hook = renderHook(() => useWhatsAppUpload(owner.userId, owner.accountId, owner.chatId), {
    wrapper: fixture.wrapper,
  });
  expect(fixture.calls).toEqual([]);
  let uploaded;
  await act(async () => {
    uploaded = await hook.result.current.upload(file);
  });
  expect(uploaded).toEqual(result);
  expect(fixture.calls).toHaveLength(1);
  expect(fixture.calls[0].path).toBe('/api/auth/leaf/whatsapp/accounts/personal%2Fa/uploads');
  expect(fixture.calls[0].body).toContain('name="chatId"');
  expect(fixture.calls[0].body).toContain(owner.chatId);
  expect(fixture.calls[0].body).toContain('filename="payload"');
  expect(fixture.calls[0].body).toContain('name="filenameUTF8"');
  expect(fixture.calls[0].body).toContain(JSON.stringify(file.name));
  expect(fixture.calls[0].body).toContain('source bytes');
});

test.each([
  { ...result, uploadId: '' },
  { ...result, chatId: 'other' },
  { ...result, filename: 'different.txt' },
  { ...result, byteLength: file.size + 1 },
  { ...result, sha256: 'missing' },
  { ...result, expiresAt: '2000-01-01T00:00:00Z' },
  { ...result, success: true },
])('invalid/mismatched metadata fails without automatic upload retries %#', async (body) => {
  fixture = await openWhatsAppHttp((_call, response) => response.end(JSON.stringify(body)));
  const hook = renderHook(() => useWhatsAppUpload(owner.userId, owner.accountId, owner.chatId), {
    wrapper: fixture.wrapper,
  });
  await act(async () => {
    await expect(hook.result.current.upload(file)).rejects.toThrow();
  });
  expect(fixture.calls).toHaveLength(1);
  expect(hook.result.current.error).toBeInstanceOf(Error);
});

test('real FormData transport preserves Unicode filename in its explicit JSON UTF8 field', async () => {
  const unicode = new File(['source bytes'], '中文報價😀.txt', { type: 'text/plain' });
  fixture = await openWhatsAppHttp((call, response) => {
    const filenameField = call.body.match(/name="filenameUTF8"\r\n\r\n([^\r\n]+)/);
    expect(filenameField).not.toBeNull();
    const filename = JSON.parse(filenameField![1]);
    expect(filename).toBe(unicode.name);
    expect(call.body).toContain('name="file"; filename="payload"');
    expect(call.body).not.toContain(`filename="${unicode.name}"`);
    expect(call.body.match(/Content-Disposition: form-data;/g)).toHaveLength(3);
    response.end(JSON.stringify({ ...result, filename }));
  });
  const hook = renderHook(() => useWhatsAppUpload(owner.userId, owner.accountId, owner.chatId), {
    wrapper: fixture.wrapper,
  });
  await act(async () => {
    await expect(hook.result.current.upload(unicode)).resolves.toEqual({
      ...result,
      filename: unicode.name,
    });
  });
  expect(fixture.calls).toHaveLength(1);
});

test.each(['cancel', 'chat', 'account', 'logout', 'unmount'])(
  'late upload after %s never succeeds or retries',
  async (change) => {
    let response: ServerResponse | undefined;
    fixture = await openWhatsAppHttp((_call, value) => {
      response = value;
    });
    const hook = renderHook(
      ({ userId, accountId, chatId }) => useWhatsAppUpload(userId, accountId, chatId),
      {
        initialProps: owner,
        wrapper: fixture.wrapper,
      },
    );
    const saved = hook.result.current;
    let pending!: Promise<WhatsAppUploadResult>;
    act(() => {
      pending = saved.upload(file);
    });
    const rejected = pending.catch((error: Error) => error);
    await waitFor(() => expect(response).toBeDefined());
    act(() => {
      if (change === 'cancel') hook.result.current.cancel();
      if (change === 'chat') hook.rerender({ ...owner, chatId: 'other' });
      if (change === 'account') hook.rerender({ ...owner, accountId: 'other' });
      if (change === 'logout') lockActiveLeafSession();
      if (change === 'unmount') hook.unmount();
    });
    await act(async () => {
      response!.end(JSON.stringify(result));
      expect(await rejected).toBeInstanceOf(Error);
    });
    expect(fixture.calls).toHaveLength(1);
    if (change !== 'cancel') expect(() => saved.upload(file)).toThrow();
  },
);

test('zero byte or nameless file fails locally and external upload failure remains failed', async () => {
  fixture = await openWhatsAppHttp((_call, response) => {
    response.statusCode = 503;
    response.end('{}');
  });
  const hook = renderHook(() => useWhatsAppUpload(owner.userId, owner.accountId, owner.chatId), {
    wrapper: fixture.wrapper,
  });
  await act(async () => {
    await expect(hook.result.current.upload(new File([], 'empty.txt'))).rejects.toThrow(
      'WHATSAPP_UPLOAD_INPUT_INVALID',
    );
  });
  expect(fixture.calls).toEqual([]);
  await act(async () => {
    await expect(hook.result.current.upload(file)).rejects.toThrow();
  });
  expect(fixture.calls).toHaveLength(1);
});

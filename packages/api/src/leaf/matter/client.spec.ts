import { createMatterClient } from './client';

const context = {
  owner: { tenantId: 'tenant', riverUserId: 'user', leafUserId: 'leaf', sessionId: 'session' },
  scope: { type: 'personal' as const, id: 'user' },
};

it('sends capture only through the dedicated service endpoint and key', async () => {
  const fetch = jest
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(new Response('{}', { status: 200 }));
  const call = createMatterClient({
    serviceUrl: 'https://matter.example',
    serviceKey: 'r'.repeat(32),
    captureKey: 'c'.repeat(32),
    timeoutMs: 1000,
    fetch: globalThis.fetch,
  });
  await call({ method: 'CAPTURE', context, body: { issues: [] } });
  const [url, options] = fetch.mock.calls[0];
  expect(String(url)).toBe('https://matter.example/v1/captures/chat');
  expect(options?.method).toBe('POST');
  expect(options?.headers).toMatchObject({
    authorization: `Bearer ${'r'.repeat(32)}`,
    'x-matter-capture-key': 'c'.repeat(32),
  });
});

it('rejects capture when its distinct technical key is absent', async () => {
  const fetch = jest.spyOn(globalThis, 'fetch');
  const call = createMatterClient({
    serviceUrl: 'https://matter.example',
    serviceKey: 'r'.repeat(32),
    timeoutMs: 1000,
    fetch: globalThis.fetch,
  });
  await expect(call({ method: 'CAPTURE', context, body: {} })).rejects.toThrow(
    'MATTER_CAPTURE_CONFIG_INVALID',
  );
  expect(fetch).not.toHaveBeenCalled();
});

it('sends a versioned Matter PATCH through the authenticated client', async () => {
  const fetch = jest
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(new Response('{"version":3}', { status: 200 }));
  const call = createMatterClient({
    serviceUrl: 'https://matter.example',
    serviceKey: 'r'.repeat(32),
    timeoutMs: 1000,
    fetch: globalThis.fetch,
  });
  await call({
    method: 'PATCH',
    context,
    matterId: '00000000-0000-4000-8000-000000000001',
    body: { expectedVersion: 2, title: 'Updated title' },
  });
  const [url, options] = fetch.mock.calls[0];
  expect(String(url)).toBe(
    'https://matter.example/v1/matters/00000000-0000-4000-8000-000000000001',
  );
  expect(options?.method).toBe('PATCH');
  expect(options?.headers).toMatchObject({
    authorization: `Bearer ${'r'.repeat(32)}`,
    'content-type': 'application/json',
  });
  expect(options?.body).toBe(JSON.stringify({ expectedVersion: 2, title: 'Updated title' }));
  await expect(
    call({
      method: 'PATCH',
      context,
      matterId: 'invalid',
      body: { expectedVersion: 1, status: 'closed' },
    }),
  ).rejects.toThrow('MATTER_INPUT_INVALID');
  expect(fetch).toHaveBeenCalledTimes(1);
});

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

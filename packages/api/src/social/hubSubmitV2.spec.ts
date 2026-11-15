import { createHubV2Submit, serializeHubV2Request } from './hubSubmitV2';

const request = {
  projectId: null,
  senderProjectScope: 'unscoped' as const,
  recipient: {
    tenantId: 't',
    address: 'agent:b',
    principalId: 'b',
    projectId: null,
    projectScope: 'unscoped' as const,
  },
  kind: 'request',
  body: 'hello',
  idempotencyKey: 'key',
};

it('rejects an oversized message body before obtaining a token or sending', async () => {
  const getSenderToken = jest.fn();
  const fetch = jest.fn();
  const send = createHubV2Submit({
    baseUrl: 'http://localhost',
    timeoutMs: 1000,
    getSenderToken,
    fetch,
  });
  const oversized = { ...request, body: 'x'.repeat(60 * 1024 + 1) };
  expect(() => serializeHubV2Request(oversized)).toThrow('HUB_V2_BODY_TOO_LARGE');
  await expect(send(oversized)).rejects.toThrow('HUB_V2_BODY_TOO_LARGE');
  expect(getSenderToken).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it('accepts the exact 60 KiB body boundary, including multibyte UTF-8', () => {
  const asciiBody = 'x'.repeat(60 * 1024);
  expect(Buffer.byteLength(asciiBody, 'utf8')).toBe(60 * 1024);
  expect(() => serializeHubV2Request({ ...request, body: asciiBody })).not.toThrow();

  const utf8Body = '界'.repeat(20 * 1024);
  expect(Buffer.byteLength(utf8Body, 'utf8')).toBe(60 * 1024);
  expect(() => serializeHubV2Request({ ...request, body: utf8Body })).not.toThrow();
  expect(() => serializeHubV2Request({ ...request, body: `${utf8Body}界` })).toThrow(
    'HUB_V2_BODY_TOO_LARGE',
  );
});

it('keeps the maximum valid fields within the 64 KiB request limit', () => {
  const maxText = 'x'.repeat(1024);
  const oversizedRequest = {
    ...request,
    recipient: {
      ...request.recipient,
      tenantId: maxText,
      address: maxText,
      principalId: maxText,
    },
    idempotencyKey: 'x'.repeat(255),
    body: 'x'.repeat(60 * 1024),
  };
  expect(Buffer.byteLength(oversizedRequest.body, 'utf8')).toBe(60 * 1024);
  const payload = serializeHubV2Request(oversizedRequest);
  expect(Buffer.byteLength(payload, 'utf8')).toBeLessThanOrEqual(64 * 1024);
});

it('enforces Hub idempotency key length before requesting a token', async () => {
  const getSenderToken = jest.fn();
  const fetch = jest.fn();
  const send = createHubV2Submit({
    baseUrl: 'http://localhost',
    timeoutMs: 1000,
    getSenderToken,
    fetch,
  });
  expect(() =>
    serializeHubV2Request({ ...request, idempotencyKey: 'k'.repeat(255) }),
  ).not.toThrow();
  const oversized = { ...request, idempotencyKey: 'k'.repeat(256) };
  expect(() => serializeHubV2Request(oversized)).toThrow('HUB_V2_IDEMPOTENCY_KEY_TOO_LONG');
  await expect(send(oversized)).rejects.toThrow('HUB_V2_IDEMPOTENCY_KEY_TOO_LONG');
  expect(getSenderToken).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it('serializes only the Hub v2 wire fields', () => {
  expect(JSON.parse(serializeHubV2Request(request))).toEqual(request);
});

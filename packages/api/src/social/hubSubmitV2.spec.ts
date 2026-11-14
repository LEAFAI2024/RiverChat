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

it('rejects an oversized payload before obtaining a token or sending', async () => {
  const getSenderToken = jest.fn();
  const fetch = jest.fn();
  const send = createHubV2Submit({
    baseUrl: 'http://localhost',
    timeoutMs: 1000,
    getSenderToken,
    fetch,
  });
  const oversized = { ...request, body: 'x'.repeat(65536) };
  expect(() => serializeHubV2Request(oversized)).toThrow('INVALID_HUB_V2_SUBMIT');
  await expect(send(oversized)).rejects.toThrow('INVALID_HUB_V2_SUBMIT');
  expect(getSenderToken).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it('serializes only the Hub v2 wire fields', () => {
  expect(JSON.parse(serializeHubV2Request(request))).toEqual(request);
});

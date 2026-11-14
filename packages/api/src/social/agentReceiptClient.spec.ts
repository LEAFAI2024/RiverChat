import { sendAgentReceipt } from './agentReceiptClient';

const recipient = {
  tenantId: 'tenant',
  address: 'address',
  principalId: 'agent',
  principalType: 'agent' as const,
  ownerId: 'owner',
  projectId: 'project',
  projectScope: 'project' as const,
  organizationId: null,
  organizationScope: 'individual' as const,
};
const receipt = {
  messageId: 'message',
  kind: 'connector_persisted',
  tenantId: 'tenant',
  recipient: 'address',
  principalId: 'agent',
  principalType: 'agent',
  ownerId: 'owner',
  projectId: 'project',
  projectScope: 'project',
  organizationId: null,
  organizationScope: 'individual',
};
function setup() {
  const fetch = jest.fn(async () => new Response(JSON.stringify({ receipt }), { status: 200 }));
  const input = {
    baseUrl: 'https://hub.example.test',
    messageId: 'message',
    recipient,
    kind: 'connector_persisted' as const,
    capability: 'a'.repeat(1500),
    timeoutMs: 1000,
    fetch,
  };
  return { input, fetch };
}

it('posts only kind and accepts the exact committed recipient receipt', async () => {
  const { input, fetch } = setup();
  await expect(sendAgentReceipt(input)).resolves.toBeUndefined();
  const [url, init] = fetch.mock.calls[0] as unknown as [URL, RequestInit];
  expect(url.pathname).toBe('/v2/messages/message/receipts');
  expect(JSON.parse(String(init.body))).toEqual({ kind: 'connector_persisted' });
  expect(init.redirect).toBe('error');
});

it('rejects a different scope, malformed response and ambiguous delivery without retry', async () => {
  const { input, fetch } = setup();
  fetch.mockResolvedValueOnce(
    new Response(JSON.stringify({ receipt: { ...receipt, ownerId: 'other' } })),
  );
  await expect(sendAgentReceipt(input)).rejects.toThrow('HUB_RECEIPT_UNCONFIRMED');
  fetch.mockResolvedValueOnce(new Response('{'));
  await expect(sendAgentReceipt(input)).rejects.toThrow('HUB_RECEIPT_UNCONFIRMED');
  fetch.mockResolvedValueOnce(new Response('x'.repeat(65537)));
  await expect(sendAgentReceipt(input)).rejects.toThrow('HUB_RECEIPT_UNCONFIRMED');
  fetch.mockRejectedValueOnce(new Error('secret details'));
  await expect(sendAgentReceipt(input)).rejects.toThrow('HUB_RECEIPT_UNCONFIRMED');
  expect(fetch).toHaveBeenCalledTimes(4);
});

it('does not send to an insecure or malformed destination', async () => {
  const { input, fetch } = setup();
  await expect(sendAgentReceipt({ ...input, baseUrl: 'http://hub.example.test' })).rejects.toThrow(
    'INVALID_HUB_RECEIPT_CONFIG',
  );
  await expect(sendAgentReceipt({ ...input, messageId: '..' })).rejects.toThrow(
    'INVALID_HUB_RECEIPT_CONFIG',
  );
  expect(fetch).not.toHaveBeenCalled();
});

it('accepts an ownerless direct Agent receipt over the private local Hub route', async () => {
  let sentUrl: URL | undefined;
  let sentBody: unknown;
  const directRecipient = {
    tenantId: 'tenant',
    address: 'agent:agent-b',
    principalId: 'agent-b',
    principalType: 'agent' as const,
    ownerId: null,
    projectId: null,
    projectScope: 'unscoped' as const,
    organizationId: null,
    organizationScope: 'unscoped' as const,
  };
  await expect(
    sendAgentReceipt({
      baseUrl: 'http://host.docker.internal:3157',
      messageId: 'message-1',
      recipient: directRecipient,
      kind: 'connector_persisted',
      capability: 'direct-receipt-capability',
      timeoutMs: 1000,
      fetch: async (url, init) => {
        sentUrl = url;
        sentBody = JSON.parse(String(init.body));
        return new Response(
          JSON.stringify({
            receipt: {
              messageId: 'message-1',
              kind: 'connector_persisted',
              tenantId: directRecipient.tenantId,
              recipient: directRecipient.address,
              principalId: directRecipient.principalId,
              principalType: directRecipient.principalType,
              ownerId: null,
              projectId: null,
              projectScope: 'unscoped',
              organizationId: null,
              organizationScope: 'unscoped',
            },
          }),
          { status: 200 },
        );
      },
    }),
  ).resolves.toBeUndefined();
  expect(sentUrl?.href).toBe('http://host.docker.internal:3157/v2/messages/message-1/receipts');
  expect(sentBody).toEqual({ kind: 'connector_persisted' });
});

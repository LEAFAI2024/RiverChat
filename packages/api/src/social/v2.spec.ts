import type { HubV2Recipient } from './v2';
import { fetchHubV2Message, parseHubV2Pointer } from './v2';

describe('Hub v2 pointer and recipient fetch', () => {
  const pointer = {
    schemaVersion: 2,
    hubConversationId: 'conversation',
    hubMessageId: 'message/one',
    senderTenantId: 'tenant-a',
    recipientTenantId: 'tenant-b',
    senderProjectId: 'project-a',
    senderProjectScope: 'project',
    recipientProjectId: null,
    recipientProjectScope: 'individual',
    senderPrincipalId: 'person-a',
    recipientPrincipalId: 'person-b',
  };
  const recipient: HubV2Recipient = {
    tenantId: 'tenant-b',
    address: 'recipient',
    principalId: 'person-b',
    principalType: 'person',
    ownerId: null,
    projectId: null,
    projectScope: 'individual',
    organizationId: null,
    organizationScope: 'individual',
  };
  const message = {
    schemaVersion: 2,
    id: 'message/one',
    topicId: 'conversation',
    tenantId: 'tenant-a',
    projectId: 'project-a',
    sender: 'sender',
    recipient: 'recipient',
    senderTenantId: 'tenant-a',
    recipientTenantId: 'tenant-b',
    senderProjectId: 'project-a',
    senderProjectScope: 'project',
    recipientProjectId: null,
    recipientProjectScope: 'individual',
    senderPrincipalId: 'person-a',
    senderPrincipalType: 'person',
    senderOwnerId: null,
    senderOrganizationId: null,
    senderOrganizationScope: 'unscoped',
    recipientPrincipalId: 'person-b',
    recipientPrincipalType: 'person',
    recipientOwnerId: null,
    recipientOrganizationId: null,
    recipientOrganizationScope: 'individual',
    kind: 'notice',
    body: 'x'.repeat(2048),
    createdAt: '2026-11-07',
  };
  const transport = (value: unknown = message, status = 200) =>
    jest.fn(
      async () =>
        new Response(JSON.stringify({ message: value }), {
          status,
          headers: { 'content-type': 'application/json' },
        }),
    );
  const run = (
    fetch: (url: URL, init: RequestInit) => Promise<Response>,
    overrides: Partial<Parameters<typeof fetchHubV2Message>[0]> = {},
  ) =>
    fetchHubV2Message({
      baseUrl: 'https://hub.example/',
      pointer,
      recipient,
      bearerToken: 'test-token',
      timeoutMs: 3000,
      fetch,
      ...overrides,
    });

  it('accepts only the exact v2 pointer shape and valid nullable scope', () => {
    expect(parseHubV2Pointer(pointer)).toEqual(pointer);
    expect(() => parseHubV2Pointer({ ...pointer, extra: 'forged' })).toThrow(
      'INVALID_HUB_V2_POINTER',
    );
    expect(() => parseHubV2Pointer({ ...pointer, schemaVersion: 1 })).toThrow(
      'INVALID_HUB_V2_POINTER',
    );
    expect(() => parseHubV2Pointer({ ...pointer, recipientProjectId: '' })).toThrow(
      'INVALID_HUB_V2_POINTER',
    );
  });

  it('fetches individual scope without projectId, using only a trusted bearer and canonical response', async () => {
    const fetch = transport({ ...message, senderSessionRefHash: 'must-not-return' });
    const actual = await run(fetch);
    const [url, options] = fetch.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.pathname).toBe('/v2/messages/message%2Fone');
    expect(url.searchParams.get('projectScope')).toBe('individual');
    expect(url.searchParams.has('projectId')).toBe(false);
    expect(options.method).toBe('GET');
    expect(options.headers).toEqual({ authorization: 'Bearer test-token' });
    expect(actual.body).toBe(message.body);
    expect(actual).not.toHaveProperty('senderSessionRefHash');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('sends projectId only for project scope', async () => {
    const p = { ...pointer, recipientProjectId: 'project /?', recipientProjectScope: 'project' };
    const r: HubV2Recipient = { ...recipient, projectId: 'project /?', projectScope: 'project' };
    const fetch = transport({
      ...message,
      recipientProjectId: r.projectId,
      recipientProjectScope: r.projectScope,
    });
    await run(fetch, { pointer: p, recipient: r });
    const [url] = fetch.mock.calls[0] as unknown as [URL];
    expect(url.searchParams.get('projectId')).toBe('project /?');
    expect(url.searchParams.get('projectScope')).toBe('project');
  });

  it('supports a typed Agent recipient without treating its owner as the recipient', async () => {
    const agent: HubV2Recipient = {
      ...recipient,
      principalType: 'agent',
      principalId: 'agent-b',
      ownerId: 'person-b',
      projectScope: 'unscoped',
    };
    const p = { ...pointer, recipientPrincipalId: 'agent-b', recipientProjectScope: 'unscoped' };
    const fetch = transport({
      ...message,
      recipientPrincipalId: 'agent-b',
      recipientPrincipalType: 'agent',
      recipientOwnerId: 'person-b',
      recipientProjectScope: 'unscoped',
    });
    const fetched = await run(fetch, { pointer: p, recipient: agent });
    expect(fetched.recipientPrincipalType).toBe('agent');
    expect(fetched.recipientOwnerId).toBe('person-b');
    const [url] = fetch.mock.calls[0] as unknown as [URL];
    expect(url.searchParams.get('projectScope')).toBe('unscoped');
    expect(url.searchParams.has('projectId')).toBe(false);
  });

  it('rejects mismatched recipient before sending and checks the fetched canonical binding', async () => {
    const fetch = transport();
    await expect(run(fetch, { recipient: { ...recipient, principalId: 'other' } })).rejects.toThrow(
      'HUB_V2_RECIPIENT_SCOPE_MISMATCH',
    );
    expect(fetch).not.toHaveBeenCalled();
    await expect(run(transport({ ...message, senderPrincipalId: 'forged' }))).rejects.toThrow(
      'HUB_V2_MESSAGE_SCOPE_MISMATCH',
    );
    await expect(run(transport({ ...message, kind: 'unknown' }))).rejects.toThrow(
      'HUB_V2_MESSAGE_SCOPE_MISMATCH',
    );
    await expect(run(transport({ ...message, recipientOwnerId: 'other' }))).rejects.toThrow(
      'HUB_V2_MESSAGE_SCOPE_MISMATCH',
    );
    await expect(
      run(transport({ ...message, recipientOrganizationScope: 'unscoped' })),
    ).rejects.toThrow('HUB_V2_MESSAGE_SCOPE_MISMATCH');
  });

  it('fails closed on authorization, invalid JSON and transport errors', async () => {
    await expect(run(transport(message, 403))).rejects.toThrow('HUB_V2_FETCH_FAILED');
    await expect(run(jest.fn(async () => new Response('invalid')))).rejects.toThrow(
      'HUB_V2_INVALID_RESPONSE',
    );
    await expect(
      run(
        jest.fn(async () => {
          throw new Error('private diagnostic');
        }),
      ),
    ).rejects.toThrow('HUB_V2_FETCH_FAILED');
  });
});

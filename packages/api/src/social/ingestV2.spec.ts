import type { SocialInboxV2Input } from '@librechat/data-schemas';
import type { HubV2Recipient } from './v2';
import { createSocialV2Ingest } from './ingestV2';

describe('Social v2 authorized ingest', () => {
  const pointer = {
    schemaVersion: 2,
    hubConversationId: 'conversation',
    hubMessageId: 'message',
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
    id: 'message',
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
    body: 'synthetic text',
    createdAt: '2026-11-10',
  };
  const setup = () => {
    const resolveAuthority = jest.fn(async () => ({
      ownerUserId: 'user-b',
      recipient,
      bearerToken: 'synthetic-token',
    }));
    const fetch = jest.fn(async () => new Response(JSON.stringify({ message }), { status: 200 }));
    const persist = jest.fn(
      async (_value: SocialInboxV2Input): Promise<'created' | 'existing' | 'conflict'> => 'created',
    );
    const receive = createSocialV2Ingest({
      hubBaseUrl: 'https://hub.example/',
      timeoutMs: 3000,
      fetch,
      resolveAuthority,
      persist,
    });
    return { receive, resolveAuthority, fetch, persist };
  };

  it('fetches for the authenticated recipient and persists the canonical message, including personal null scope', async () => {
    const { receive, resolveAuthority, fetch, persist } = setup();
    expect(await receive('user-b', pointer)).toBe('created');
    expect(resolveAuthority).toHaveBeenCalledWith('user-b', pointer);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(persist).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: 'tenant-b',
        ownerUserId: 'user-b',
        principalType: 'person',
        projectId: null,
        hubMessageId: 'message',
      }),
    );
    expect(JSON.parse(persist.mock.calls[0][0].content)).toMatchObject({
      id: 'message',
      body: 'synthetic text',
    });
  });

  it('rejects a different authenticated user, forged recipient scope and malformed pointer', async () => {
    const { receive, fetch, persist } = setup();
    await expect(receive('different-user', pointer)).rejects.toThrow(
      'SOCIAL_RECIPIENT_UNAUTHORIZED',
    );
    await expect(receive('user-b', { ...pointer, recipientTenantId: 'other' })).rejects.toThrow(
      'HUB_V2_RECIPIENT_SCOPE_MISMATCH',
    );
    await expect(receive('user-b', { ...pointer, schemaVersion: 1 })).rejects.toThrow(
      'INVALID_HUB_V2_POINTER',
    );
    expect(fetch).not.toHaveBeenCalled();
    expect(persist).not.toHaveBeenCalled();
  });

  it('propagates denial or persistence conflicts and never acknowledges a receipt', async () => {
    const { receive, fetch, persist } = setup();
    fetch.mockResolvedValueOnce(new Response('', { status: 403 }));
    await expect(receive('user-b', pointer)).rejects.toThrow('HUB_V2_FETCH_FAILED');
    expect(persist).not.toHaveBeenCalled();
    persist.mockResolvedValueOnce('conflict');
    await expect(receive('user-b', pointer)).rejects.toThrow('SOCIAL_INBOX_CONFLICT');
    persist.mockResolvedValueOnce('existing');
    expect(await receive('user-b', pointer)).toBe('existing');
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('fails closed when current authority or persistence is unavailable', async () => {
    const { receive, resolveAuthority, fetch, persist } = setup();
    resolveAuthority.mockRejectedValueOnce(new Error('AUTHORITY_UNAVAILABLE'));
    await expect(receive('user-b', pointer)).rejects.toThrow('AUTHORITY_UNAVAILABLE');
    expect(fetch).not.toHaveBeenCalled();
    persist.mockRejectedValueOnce(new Error('STORAGE_UNAVAILABLE'));
    await expect(receive('user-b', pointer)).rejects.toThrow('STORAGE_UNAVAILABLE');
  });
});

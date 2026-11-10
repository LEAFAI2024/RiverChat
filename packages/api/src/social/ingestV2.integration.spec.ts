import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createSocialInboxV2Methods } from '@librechat/data-schemas';
import type { HubV2Recipient } from './v2';
import { createSocialV2Ingest } from './ingestV2';

describe('Social v2 ingest with durable inbox', () => {
  let server: MongoMemoryServer;
  let db: mongoose.Mongoose;
  let allowed: boolean;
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
  beforeAll(async () => {
    server = await MongoMemoryServer.create();
    db = new mongoose.Mongoose();
    await db.connect(server.getUri());
    createSocialInboxV2Methods(db, async () => allowed);
  });
  beforeEach(async () => {
    allowed = true;
    await db.model('SocialInboxV2').deleteMany({});
  });
  afterAll(async () => {
    await db.disconnect();
    await server.stop();
  });
  const setup = (body: unknown = message) => {
    const inbox = createSocialInboxV2Methods(db, async () => allowed);
    const fetch = jest.fn(
      async () => new Response(JSON.stringify({ message: body }), { status: 200 }),
    );
    const receive = createSocialV2Ingest({
      hubBaseUrl: 'https://hub.example/',
      timeoutMs: 3000,
      fetch,
      resolveAuthority: async () => ({
        ownerUserId: 'user-b',
        recipient,
        bearerToken: 'synthetic-token',
      }),
      persist: inbox.persist,
    });
    return { inbox, fetch, receive };
  };

  it('persists a canonical message once when the same pointer arrives repeatedly', async () => {
    const { inbox, receive } = setup();
    expect(await receive('user-b', pointer)).toBe('created');
    expect(await receive('user-b', pointer)).toBe('existing');
    const saved = await inbox.get({
      tenantId: 'tenant-b',
      recipient: 'recipient',
      principalId: 'person-b',
      principalType: 'person',
      ownerUserId: 'user-b',
      projectId: null,
      projectScope: 'individual',
      hubMessageId: 'message',
    });
    expect(JSON.parse(saved?.content ?? '{}')).toMatchObject({
      id: 'message',
      body: 'synthetic text',
    });
    expect(await db.model('SocialInboxV2').countDocuments()).toBe(1);
  });

  it('does not persist a mismatched canonical recipient or a message after authority is revoked', async () => {
    const invalid = setup({ ...message, recipient: 'someone-else' });
    await expect(invalid.receive('user-b', pointer)).rejects.toThrow(
      'HUB_V2_MESSAGE_SCOPE_MISMATCH',
    );
    expect(await db.model('SocialInboxV2').countDocuments()).toBe(0);
    const normal = setup();
    allowed = false;
    await expect(normal.receive('user-b', pointer)).rejects.toThrow('SOCIAL_INBOX_FORBIDDEN');
    expect(await db.model('SocialInboxV2').countDocuments()).toBe(0);
  });
});

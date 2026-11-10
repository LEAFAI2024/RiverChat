import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { SocialInboxV2Input } from './socialInboxV2';
import { createSocialInboxV2Methods } from './socialInboxV2';

describe('Social v2 inbox', () => {
  let server: MongoMemoryServer;
  let connection: mongoose.Mongoose;
  let allowed = true;
  let unavailable = false;
  const personal: SocialInboxV2Input = {
    tenantId: 'tenant-b',
    recipient: 'recipient-b',
    principalId: 'person-b',
    principalType: 'person',
    ownerUserId: 'user-b',
    projectScope: 'individual',
    projectId: null,
    hubMessageId: 'message-1',
    content: 'synthetic message',
  };
  const authorize = async () => {
    if (unavailable) throw new Error('AUTHORITY_UNAVAILABLE');
    return allowed;
  };
  beforeAll(async () => {
    server = await MongoMemoryServer.create();
    connection = new mongoose.Mongoose();
    await connection.connect(server.getUri());
    createSocialInboxV2Methods(connection, authorize);
  });
  beforeEach(async () => {
    allowed = true;
    unavailable = false;
    await connection.model('SocialInboxV2').deleteMany({});
  });
  afterAll(async () => {
    await connection.disconnect();
    await server.stop();
  });

  it('persists concurrent personal retries once and reads the saved message', async () => {
    const inbox = createSocialInboxV2Methods(connection, authorize);
    const results = await Promise.all(Array.from({ length: 8 }, () => inbox.persist(personal)));
    expect(results.filter((result) => result === 'created')).toHaveLength(1);
    expect(results.filter((result) => result === 'existing')).toHaveLength(7);
    expect(await inbox.get(personal)).toEqual(personal);
  });

  it('rejects reuse across project, owner, principal or content without altering the original', async () => {
    const inbox = createSocialInboxV2Methods(connection, authorize);
    expect(await inbox.persist(personal)).toBe('created');
    for (const changed of [
      { ...personal, projectScope: 'project' as const, projectId: 'project-b' },
      { ...personal, projectScope: 'unscoped' as const },
      { ...personal, ownerUserId: 'other' },
      { ...personal, principalId: 'other' },
    ]) {
      expect(await inbox.persist(changed)).toBe('conflict');
      expect(await inbox.get(changed)).toBeNull();
    }
    expect(await inbox.persist({ ...personal, content: 'different' })).toBe('conflict');
    expect(await inbox.get(personal)).toEqual(personal);
  });

  it('keeps project and personal recipients isolated and rejects invalid scope combinations', async () => {
    const inbox = createSocialInboxV2Methods(connection, authorize);
    const project: SocialInboxV2Input = {
      ...personal,
      recipient: 'project-recipient',
      projectScope: 'project',
      projectId: 'project-b',
    };
    expect(await inbox.persist(personal)).toBe('created');
    expect(await inbox.persist(project)).toBe('created');
    expect(await inbox.get(project)).toEqual(project);
    await expect(inbox.persist({ ...project, projectId: null })).rejects.toThrow(
      'INVALID_SOCIAL_INBOX_SCOPE',
    );
    await expect(inbox.persist({ ...personal, projectId: '' })).rejects.toThrow(
      'INVALID_SOCIAL_INBOX_SCOPE',
    );
    await expect(
      inbox.persist({ ...personal, principalType: 'agent' } as unknown as SocialInboxV2Input),
    ).rejects.toThrow('INVALID_SOCIAL_INBOX_SCOPE');
  });

  it('checks current authorization before each read or write and preserves operational errors', async () => {
    const inbox = createSocialInboxV2Methods(connection, authorize);
    await inbox.persist(personal);
    allowed = false;
    await expect(inbox.get(personal)).rejects.toThrow('SOCIAL_INBOX_FORBIDDEN');
    await expect(inbox.persist(personal)).rejects.toThrow('SOCIAL_INBOX_FORBIDDEN');
    unavailable = true;
    await expect(inbox.get(personal)).rejects.toThrow('AUTHORITY_UNAVAILABLE');
  });

  it('isolates tenants even when recipient and message identifiers match', async () => {
    const inbox = createSocialInboxV2Methods(connection, authorize);
    const otherTenant = { ...personal, tenantId: 'tenant-c', content: 'other tenant' };
    expect(await inbox.persist(personal)).toBe('created');
    expect(await inbox.get(otherTenant)).toBeNull();
    expect(await inbox.persist(otherTenant)).toBe('created');
    expect(await inbox.get(otherTenant)).toEqual(otherTenant);
    expect(await inbox.get(personal)).toEqual(personal);
  });

  it('reports a database outage and permits a retry after reconnecting', async () => {
    const inbox = createSocialInboxV2Methods(connection, authorize);
    connection.set('bufferCommands', false);
    await connection.disconnect();
    await expect(inbox.persist(personal)).rejects.toThrow();
    await connection.connect(server.getUri());
    expect(await inbox.persist(personal)).toBe('created');
    expect(await inbox.get(personal)).toEqual(personal);
    connection.set('bufferCommands', true);
  });
});

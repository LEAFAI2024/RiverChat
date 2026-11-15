import express from 'express';
import { PermissionTypes } from 'librechat-data-provider';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { IRole, IUser } from '@librechat/data-schemas';
import type { Request } from 'express';
import type { PrivateEmailActor } from './private';
import { createLeafFeatureAuthorizer, LeafFeatureError } from '../features/permissions';
import { RoundcubeSourceStaleError } from './readTransport';
import { createPrivateEmailReader } from './private';
import { registerPrivateEmailReadTool } from './mcp';

async function setup(canReadEmail?: (actor: PrivateEmailActor) => Promise<boolean>) {
  const actor = {
    userId: 'owner',
    tenantId: 'tenant',
    sessionId: 'session',
    surface: 'ai' as const,
    projectId: 'project',
    conversationId: 'conversation',
  };
  const deps = {
    isSessionValid: jest.fn().mockResolvedValue(true),
    canReadEmail: canReadEmail ?? jest.fn().mockResolvedValue(true),
    isProjectAllowed: jest.fn().mockResolvedValue(true),
    isPrivateContext: jest.fn().mockResolvedValue(true),
    findMailbox: jest.fn().mockResolvedValue({
      id: 'mailbox',
      tenantId: 'tenant',
      ownerUserId: 'owner',
      active: true,
      revision: 1,
    }),
    readMailbox: jest.fn().mockResolvedValue({ folders: ['private content'] }),
  };
  const server = new McpServer({ name: 'private-email-test', version: '1.0.0' });
  registerPrivateEmailReadTool(server, {
    maxResponseBytes: 1024,
    resolveContext: async () => ({ actor, mailboxId: 'mailbox' }),
    read: createPrivateEmailReader(deps),
  });
  const client = new Client({ name: 'private-email-test-client', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return {
    actor,
    deps,
    client,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

it('reads with the authenticated owner and selected project over real MCP', async () => {
  const harness = await setup();
  try {
    const result = await harness.client.callTool({
      name: 'private_email_read',
      arguments: { operation: 'folders' },
    });
    expect(result.isError).not.toBe(true);
    expect(JSON.stringify(result.content)).toContain('private content');
    expect(JSON.stringify(result.content)).toContain('private_personal');
    expect(result._meta).toEqual({
      'leaf.privateSource': {
        classification: 'private_personal',
        tenantId: 'tenant',
        ownerUserId: 'owner',
        mailboxId: 'mailbox',
        mailboxRevision: 1,
        responseSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      },
    });
    expect(harness.deps.isProjectAllowed).toHaveBeenCalledTimes(2);
  } finally {
    await harness.close();
  }
});

it('blocks real MCP dispatch when the authenticated role lacks Email READ', async () => {
  const req = Object.create(express.request) as Request;
  req.user = { id: 'owner', role: 'READ_ONLY' } as IUser;
  const role = {
    name: 'READ_ONLY',
    permissions: {
      [PermissionTypes.LEAF_EMAIL]: {
        USE: true,
        READ: false,
        CREATE: false,
        UPDATE: false,
        DELETE: false,
      },
    },
  } as IRole;
  const getRoleByName = jest.fn(async () => role);
  const authorize = createLeafFeatureAuthorizer(req, { getRoleByName });
  const harness = await setup(async () => {
    try {
      await authorize(PermissionTypes.LEAF_EMAIL, 'READ');
      return true;
    } catch (error) {
      if (!(error instanceof LeafFeatureError) || error.code !== 'LEAF_FEATURE_DENIED') throw error;
      return false;
    }
  });
  try {
    const result = await harness.client.callTool({
      name: 'private_email_read',
      arguments: { operation: 'folders' },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('EMAIL_ACCESS_DENIED');
    expect(getRoleByName).toHaveBeenCalledTimes(1);
    expect(harness.deps.readMailbox).not.toHaveBeenCalled();
  } finally {
    await harness.close();
  }
});

it('does not let a tool caller select another owner or project', async () => {
  const harness = await setup();
  try {
    const result = await harness.client.callTool({
      name: 'private_email_read',
      arguments: { operation: 'folders', userId: 'other', projectId: 'other' },
    });
    expect(result.isError).toBe(true);
    expect(harness.deps.readMailbox).not.toHaveBeenCalled();
  } finally {
    await harness.close();
  }
});

it('does not return private content when project access is revoked', async () => {
  const harness = await setup();
  try {
    harness.deps.isProjectAllowed.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const result = await harness.client.callTool({
      name: 'private_email_read',
      arguments: { operation: 'folders' },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).not.toContain('private content');
  } finally {
    await harness.close();
  }
});

it('does not read a mailbox owned by another user', async () => {
  const harness = await setup();
  try {
    harness.deps.findMailbox.mockResolvedValue({
      id: 'mailbox',
      tenantId: 'tenant',
      ownerUserId: 'other',
      active: true,
      revision: 1,
    });
    const result = await harness.client.callTool({
      name: 'private_email_read',
      arguments: { operation: 'folders' },
    });
    expect(result.isError).toBe(true);
    expect(harness.deps.readMailbox).not.toHaveBeenCalled();
  } finally {
    await harness.close();
  }
});

it('does not read private mail from a shared memory context', async () => {
  const harness = await setup();
  try {
    harness.deps.isPrivateContext.mockResolvedValue(false);
    const result = await harness.client.callTool({
      name: 'private_email_read',
      arguments: { operation: 'folders' },
    });
    expect(result.isError).toBe(true);
    expect(harness.deps.readMailbox).not.toHaveBeenCalled();
  } finally {
    await harness.close();
  }
});

it('rejects incomplete operation arguments before reaching the mailbox', async () => {
  const harness = await setup();
  try {
    const result = await harness.client.callTool({
      name: 'private_email_read',
      arguments: { operation: 'read', folder: 'INBOX' },
    });
    expect(result.isError).toBe(true);
    expect(harness.deps.readMailbox).not.toHaveBeenCalled();
  } finally {
    await harness.close();
  }
});

it('asks the caller to re-search a stale batch without returning mail', async () => {
  const harness = await setup();
  try {
    harness.deps.readMailbox.mockRejectedValue(new RoundcubeSourceStaleError('private detail'));
    const result = await harness.client.callTool({
      name: 'private_email_read',
      arguments: { operation: 'read_many', folder: 'INBOX', uids: ['1'], uidValidity: '12' },
    });
    expect(result.isError).toBe(true);
    expect(result.content).toEqual([{ type: 'text', text: 'EMAIL_SOURCE_STALE' }]);
  } finally {
    await harness.close();
  }
});

it('does not disclose provider errors', async () => {
  const harness = await setup();
  try {
    harness.deps.readMailbox.mockRejectedValue(new Error('sensitive provider detail'));
    const result = await harness.client.callTool({
      name: 'private_email_read',
      arguments: { operation: 'folders' },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).not.toContain('sensitive provider detail');
  } finally {
    await harness.close();
  }
});

it('does not return unexpected credential fields from the provider', async () => {
  const harness = await setup();
  try {
    harness.deps.readMailbox.mockResolvedValue({ folders: [], credential: 'sensitive secret' });
    const result = await harness.client.callTool({
      name: 'private_email_read',
      arguments: { operation: 'folders' },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).not.toContain('sensitive secret');
  } finally {
    await harness.close();
  }
});

it('rejects oversized provider results', async () => {
  const harness = await setup();
  try {
    harness.deps.readMailbox.mockResolvedValue({ folders: ['x'.repeat(2048)] });
    const result = await harness.client.callTool({
      name: 'private_email_read',
      arguments: { operation: 'folders' },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('EMAIL_RESPONSE_TOO_LARGE');
  } finally {
    await harness.close();
  }
});

it('returns the same exact search count over real MCP without claiming a total', async () => {
  const harness = await setup();
  try {
    harness.deps.readMailbox.mockResolvedValueOnce({
      messages: [],
      truncated: true,
      uidValidity: '12',
    });
    const result = await harness.client.callTool({
      name: 'private_email_read',
      arguments: { operation: 'search', folder: 'INBOX', query: '中文' },
    });
    expect(result.isError).not.toBe(true);
    expect(result.content).toEqual([
      {
        type: 'text',
        text: expect.stringContaining('"searchSummary":{"returnedCount":0,"hasMore":true}'),
      },
    ]);
  } finally {
    await harness.close();
  }
});

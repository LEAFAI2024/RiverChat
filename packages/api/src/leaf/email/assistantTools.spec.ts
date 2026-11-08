import type { PrivateEmailActor, PrivateEmailReadResult } from './private';
import type { PrivateEmailAssistantPort } from './assistantTools';
import { createPrivateEmailAssistantReadTool } from './assistantTools';
import { LeafFeatureError } from '../features/permissions';

const actor: PrivateEmailActor = {
  userId: 'owner',
  tenantId: 'tenant',
  sessionId: 'session',
  surface: 'ai',
  projectId: 'project',
  conversationId: 'conversation',
};

const privateReadResult: PrivateEmailReadResult<unknown> = {
  ok: true,
  value: { folders: ['INBOX', 'PRIVATE_EMAIL_MARKER'] },
  source: {
    classification: 'private_personal',
    tenantId: 'tenant',
    ownerUserId: 'owner',
    mailboxId: 'mailbox',
    mailboxRevision: 1,
  },
};

function setup(overrides: Partial<PrivateEmailAssistantPort> = {}) {
  const authorizeRead = jest.fn().mockResolvedValue(undefined);
  const port: PrivateEmailAssistantPort = {
    maxResponseBytes: 4096,
    authorizeRead,
    canUseContext: jest.fn().mockResolvedValue(true),
    protectConversation: jest.fn().mockResolvedValue(true),
    resolveContext: jest.fn().mockResolvedValue({ actor, mailboxId: 'mailbox' }),
    read: jest.fn().mockResolvedValue(privateReadResult),
    ...overrides,
  };
  const tool = createPrivateEmailAssistantReadTool(port, 'project', 'conversation', 4096);
  return { port, authorizeRead, tool };
}

it('reads the owner mailbox through the request-scoped MCP adapter', async () => {
  const { port, authorizeRead, tool } = setup();

  const result = await tool.invoke({ operation: 'folders' });

  expect(result).toContain('PRIVATE_EMAIL_MARKER');
  expect(port.resolveContext).toHaveBeenCalledWith('project', 'conversation');
  expect(port.read).toHaveBeenCalledWith(actor, 'mailbox', { operation: 'folders' });
  expect(port.protectConversation).toHaveBeenCalledTimes(1);
  expect(authorizeRead).toHaveBeenCalledTimes(5);
});

it('rejects tool arguments that try to override the trusted user, project, or conversation', async () => {
  const { port, tool } = setup();

  await expect(
    tool.invoke({
      operation: 'folders',
      userId: 'other-user',
      projectId: 'other-project',
      conversationId: 'shared-conversation',
    }),
  ).rejects.toThrow('Unrecognized key');

  expect(port.resolveContext).not.toHaveBeenCalled();
  expect(port.read).not.toHaveBeenCalled();
  expect(port.protectConversation).not.toHaveBeenCalled();
});

it('does not dispatch MCP when the current role lacks Email USE and READ', async () => {
  const { port, authorizeRead, tool } = setup({
    canUseContext: jest.fn().mockResolvedValue(true),
  });
  authorizeRead.mockRejectedValue(new LeafFeatureError('LEAF_FEATURE_DENIED', 403));

  const result = await tool.invoke({ operation: 'folders' });

  expect(result).toBe('EMAIL_ACCESS_DENIED');
  expect(port.resolveContext).not.toHaveBeenCalled();
  expect(port.read).not.toHaveBeenCalled();
});

it.each([false, undefined])(
  'does not read when durable protection is not confirmed (%s)',
  async (result) => {
    const { port, tool } = setup({ protectConversation: jest.fn().mockResolvedValue(result) });
    await expect(tool.invoke({ operation: 'folders' })).resolves.toBe('EMAIL_ACCESS_DENIED');
    expect(port.protectConversation).toHaveBeenCalledWith('project', 'conversation');
    expect(port.read).not.toHaveBeenCalled();
  },
);

it('drops provider content when Email READ is revoked during a read', async () => {
  const { port, authorizeRead, tool } = setup();
  authorizeRead
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new LeafFeatureError('LEAF_FEATURE_DENIED', 403));

  const result = await tool.invoke({ operation: 'folders' });

  expect(result).toBe('EMAIL_ACCESS_DENIED');
  expect(result).not.toContain('PRIVATE_EMAIL_MARKER');
  expect(port.read).toHaveBeenCalledTimes(1);
  expect(port.protectConversation).toHaveBeenCalledTimes(1);
});

it('drops provider content when Email access is revoked before the final response', async () => {
  const { port, authorizeRead, tool } = setup();
  authorizeRead
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new LeafFeatureError('LEAF_FEATURE_DENIED', 403));

  const result = await tool.invoke({ operation: 'folders' });

  expect(result).toBe('EMAIL_ACCESS_DENIED');
  expect(result).not.toContain('PRIVATE_EMAIL_MARKER');
  expect(port.read).toHaveBeenCalledTimes(1);
});

it('hides a final authorization service failure and drops provider content', async () => {
  const { port, authorizeRead, tool } = setup();
  authorizeRead
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error('private authorization backend detail'));

  const result = await tool.invoke({ operation: 'folders' });

  expect(result).toBe('EMAIL_READ_FAILED');
  expect(result).not.toContain('PRIVATE_EMAIL_MARKER');
  expect(result).not.toContain('private authorization backend detail');
  expect(port.read).toHaveBeenCalledTimes(1);
});

it('drops provider content when private scope changes before the final response', async () => {
  const canUseContext = jest
    .fn<Promise<boolean>, [string | null, string]>()
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(false);
  const { port, tool } = setup({ canUseContext });

  const result = await tool.invoke({ operation: 'folders' });

  expect(result).toBe('EMAIL_ACCESS_DENIED');
  expect(result).not.toContain('PRIVATE_EMAIL_MARKER');
  expect(port.read).toHaveBeenCalledTimes(1);
});

it('reports role lookup failure as unavailable instead of access denied', async () => {
  const { port, authorizeRead, tool } = setup();
  authorizeRead.mockRejectedValue(new LeafFeatureError('LEAF_ROLE_LOOKUP_UNAVAILABLE', 503));

  const result = await tool.invoke({ operation: 'folders' });

  expect(result).toBe('EMAIL_READ_FAILED');
  expect(port.resolveContext).not.toHaveBeenCalled();
  expect(port.read).not.toHaveBeenCalled();
});

it('hides private conversation lookup errors and does not read mail', async () => {
  const { port, tool } = setup({
    canUseContext: jest.fn().mockRejectedValue(new Error('private database detail')),
  });

  await expect(tool.invoke({ operation: 'folders' })).resolves.toBe('EMAIL_READ_FAILED');
  expect(port.resolveContext).not.toHaveBeenCalled();
  expect(port.read).not.toHaveBeenCalled();
});

it('drops provider content when the conversation becomes shared during a read', async () => {
  const canUseContext = jest
    .fn<Promise<boolean>, [string | null, string]>()
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(false);
  const { port, tool } = setup({ canUseContext });

  const result = await tool.invoke({ operation: 'folders' });

  expect(result).toContain('EMAIL_ACCESS_DENIED');
  expect(result).not.toContain('PRIVATE_EMAIL_MARKER');
  expect(port.read).toHaveBeenCalledTimes(1);
});

it('does not register a readable context when private scope verification fails', async () => {
  const { port, tool } = setup({
    canUseContext: jest.fn().mockResolvedValue(false),
  });

  const result = await tool.invoke({ operation: 'folders' });

  expect(result).toBe('EMAIL_ACCESS_DENIED');
  expect(port.resolveContext).not.toHaveBeenCalled();
  expect(port.read).not.toHaveBeenCalled();
});

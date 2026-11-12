import { TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY, toJsonSchema } from '@librechat/agents';
import type { PrivateEmailAssistantPort } from './assistantTools';
import {
  createPrivateEmailCapabilities,
  createPrivateEmailReadCapabilities,
  privateEmailDraftCreateCapabilityId,
  privateEmailDraftUpdateCapabilityId,
  privateEmailSendCapabilityId,
  privateEmailReadCapabilityId,
  privateEmailSearchCapabilityId,
} from './capabilities';

const actor = {
  userId: 'user',
  tenantId: 'tenant',
  sessionId: 'session',
  surface: 'ai' as const,
  projectId: 'private-project',
  conversationId: 'conversation',
};
function setup() {
  const port: PrivateEmailAssistantPort = {
    authorizeRead: jest.fn().mockResolvedValue(undefined),
    canUseContext: jest.fn().mockResolvedValue(true),
    protectConversation: jest.fn().mockResolvedValue(true),
    resolveContext: jest.fn().mockResolvedValue({ actor, mailboxId: 'mailbox' }),
    read: jest.fn().mockResolvedValue({
      ok: true,
      value: { folders: ['INBOX'] },
      source: {
        classification: 'private_personal',
        tenantId: 'tenant',
        ownerUserId: 'user',
        mailboxId: 'mailbox',
        mailboxRevision: 1,
      },
    }),
    maxResponseBytes: 4096,
  };
  const isGroupAllowed = jest.fn(
    async ({
      groupId,
      projectId,
      conversationId,
    }: {
      groupId: string;
      projectId: string | null;
      conversationId: string;
    }) => groupId === '123' && projectId === 'private-project' && conversationId === 'conversation',
  );
  return {
    port,
    isGroupAllowed,
    ...createPrivateEmailReadCapabilities({
      port,
      projectId: 'private-project',
      conversationId: 'conversation',
      groupId: '123',
      maxResultChars: 4096,
      isGroupAllowed,
    }),
  };
}

it('registers search and read descriptors for the existing authorized MCP tool', async () => {
  const { tools, resolvers, isGroupAllowed } = setup();
  for (const [index, id] of [
    privateEmailSearchCapabilityId,
    privateEmailReadCapabilityId,
  ].entries()) {
    const descriptor = await resolvers.get(id)?.('123');
    expect(descriptor).toMatchObject({
      id,
      groupId: '123',
      revision: index === 0 ? 4 : 2,
      tool: tools[index].name,
    });
    expect(descriptor?.parameters).toBeDefined();
  }
  await expect(tools[0].invoke({ operation: 'read', folder: 'INBOX', uid: '1' })).rejects.toThrow();
  await expect(
    tools[1].invoke({ operation: 'search', folder: 'INBOX', query: 'x' }),
  ).rejects.toThrow();
  expect(isGroupAllowed).toHaveBeenCalledWith({
    groupId: '123',
    projectId: 'private-project',
    conversationId: 'conversation',
  });
});

it.each([false, true])('reads selected messages in one MCP call; revoked=%s', async (revoked) => {
  const { port, tools, isGroupAllowed } = setup();
  const input = { folder: 'INBOX', uids: ['1', '2'], bodyMaxBytes: 1024, uidValidity: '12' };
  jest.mocked(port.read).mockImplementationOnce(async () => {
    if (revoked) isGroupAllowed.mockResolvedValue(false);
    return {
      ok: true,
      source: {
        classification: 'private_personal',
        tenantId: 'tenant',
        ownerUserId: 'user',
        mailboxId: 'mailbox',
        mailboxRevision: 1,
      },
      value: {
        uidValidity: '12',
        messages: input.uids.map((uid) => ({
          message: {
            uid,
            subject: 'Synthetic',
            from: '',
            date: '',
          },
          body: 'Synthetic excerpt',
          bodyTruncated: true,
          bodyUnavailable: false,
          attachmentsOmitted: true,
        })),
      },
    };
  });
  const result = await tools[1].invoke(input);
  expect(port.read).toHaveBeenCalledTimes(1);
  expect(port.read).toHaveBeenCalledWith(actor, 'mailbox', { ...input, operation: 'read_many' });
  if (revoked) expect(result).toBe('EMAIL_ACCESS_DENIED');
  else expect(JSON.parse(result).data.messages).toHaveLength(2);
});

it('forwards search UIDVALIDITY when the assistant reads one full message', async () => {
  const { port, tools } = setup();
  const message = {
    uid: '7',
    subject: 'Synthetic',
    from: 'sender@example.test',
    to: '',
    cc: '',
    date: '',
    size: null,
    flags: [],
  };
  const input = { folder: 'INBOX', uid: '7', uidValidity: '12' };
  jest.mocked(port.read).mockResolvedValueOnce({
    ok: true,
    source: {
      classification: 'private_personal',
      tenantId: 'tenant',
      ownerUserId: 'user',
      mailboxId: 'mailbox',
      mailboxRevision: 1,
    },
    value: {
      message,
      body: 'Synthetic body',
      bodyTruncated: false,
      bodyUnavailable: false,
      attachments: [],
      attachmentsTruncated: false,
      uidValidity: '12',
    },
  });
  const result = await tools[1].invoke(input);
  expect(port.read).toHaveBeenCalledWith(actor, 'mailbox', { ...input, operation: 'read' });
  expect(JSON.parse(result).data.uidValidity).toBe('12');
});

it.each([
  {},
  { uid: '1', uids: ['1'] },
  { uid: '1', bodyMaxBytes: 1025 },
  { uids: ['1', '1'], uidValidity: '12' },
  { uids: ['1'] },
])('rejects ambiguous read selections at the discovered tool boundary: %j', async (selection) => {
  const { tools, port } = setup();
  await expect(tools[1].invoke({ folder: 'INBOX', ...selection })).rejects.toThrow();
  expect(port.read).not.toHaveBeenCalled();
});

function writeSetup(allowUpdate = true) {
  const base = setup();
  const draftPort = {
    authorizeCreate: jest.fn().mockResolvedValue(undefined),
    ...(allowUpdate ? { authorizeUpdate: jest.fn().mockResolvedValue(undefined) } : {}),
    resolveOperationId: jest.fn().mockResolvedValue('11111111-1111-4111-8111-111111111111'),
    write: jest.fn().mockResolvedValue({ ok: true as const, draft: { uid: 7, uidValidity: 42 } }),
  };
  const sendPort = {
    authorize: jest.fn().mockResolvedValue(undefined),
    canUseContext: jest.fn().mockResolvedValue(true),
    send: jest.fn().mockResolvedValue({
      ok: true as const,
      status: 'sent' as const,
      sentReference: {
        folder: 'INBOX.Sent',
        uid: '64',
        uidValidity: '991',
        mailboxId: 'a'.repeat(24),
        mailboxRevision: 1,
      },
    }),
  };
  return {
    ...base,
    draftPort,
    sendPort,
    ...createPrivateEmailCapabilities({
      port: base.port,
      isGroupAllowed: base.isGroupAllowed,
      projectId: 'private-project',
      conversationId: 'conversation',
      groupId: '123',
      maxResultChars: 4096,
      draftPort,
      sendPort,
    }),
  };
}

const sendInput = {
  action: 'send',
  to: ['customer@example.test'],
  cc: [],
  bcc: [],
  subject: 'Synthetic greeting',
  text: 'Hello',
  attachments: [],
};
const toolConfig = {
  configurable: { [TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY]: JSON.stringify(['response', 5]) },
};

it('discovers draft and send schemas without writing or consuming approval', async () => {
  const { resolvers, draftPort, sendPort } = writeSetup();
  expect(resolvers.size).toBe(5);
  await expect(resolvers.get(privateEmailDraftCreateCapabilityId)?.('123')).resolves.toMatchObject({
    id: privateEmailDraftCreateCapabilityId,
    tool: 'leaf_private_email_draft',
    parameters: expect.any(Object),
  });
  await expect(resolvers.get(privateEmailSendCapabilityId)?.('123')).resolves.toMatchObject({
    id: privateEmailSendCapabilityId,
    tool: 'leaf_private_email_send',
    parameters: expect.any(Object),
  });
  await expect(resolvers.get(privateEmailSendCapabilityId)?.('456')).rejects.toMatchObject({
    code: 'LEAF_FEATURE_DENIED',
  });
  expect(draftPort.write).not.toHaveBeenCalled();
  expect(sendPort.send).not.toHaveBeenCalled();
});

it('exposes every Email tool with an object-shaped provider function schema', () => {
  const { tools } = writeSetup();
  expect(tools.map((tool) => tool.name).sort()).toEqual([
    'leaf_private_email_draft',
    'leaf_private_email_message_read',
    'leaf_private_email_search',
    'leaf_private_email_send',
  ]);
  for (const selected of tools) {
    expect(toJsonSchema(selected.schema)).toMatchObject({
      definitions: { '': { type: 'object' } },
    });
  }
});

it('executes send through the existing MCP tool with actual SDK invocation coordinates', async () => {
  const { tools, sendPort, port } = writeSetup();
  const send = tools.find((entry) => entry.name === 'leaf_private_email_send')!;
  const result = await send.invoke(
    { type: 'tool_call', id: 'call-1', name: send.name, args: sendInput },
    toolConfig,
  );
  expect(result.content).toBe(
    `EMAIL_SEND_ACCEPTED\nEMAIL_SENT_REFERENCE ${JSON.stringify({
      folder: 'INBOX.Sent',
      uid: '64',
      uidValidity: '991',
      mailboxId: 'a'.repeat(24),
      mailboxRevision: 1,
    })}`,
  );
  expect(sendPort.send).toHaveBeenCalledWith(
    sendInput,
    {
      toolCall: { id: 'call-1' },
      ...toolConfig,
    },
    expect.any(AbortSignal),
  );
  expect(port.protectConversation).toHaveBeenCalledWith('private-project', 'conversation');
});

it('describes draft create and update separately and omits an unconnected update host', async () => {
  const f = writeSetup();
  for (const [id, operation] of [
    [privateEmailDraftCreateCapabilityId, 'create'],
    [privateEmailDraftUpdateCapabilityId, 'update'],
  ]) {
    const descriptor = await f.resolvers.get(id)?.('123');
    expect(descriptor?.parameters).toMatchObject({
      definitions: { '': { properties: { operation: { const: operation } } } },
    });
  }
  expect(f.tools.filter((entry) => entry.name === 'leaf_private_email_draft')).toHaveLength(1);
  const createOnly = writeSetup(false);
  expect(createOnly.resolvers.has(privateEmailDraftUpdateCapabilityId)).toBe(false);
  await expect(
    createOnly.resolvers.get(privateEmailDraftCreateCapabilityId)?.('123'),
  ).resolves.toBeDefined();
});

it('rejects send after discovery when group or private protection has been revoked', async () => {
  const f = writeSetup();
  await f.resolvers.get(privateEmailSendCapabilityId)?.('123');
  const send = f.tools.find((entry) => entry.name === 'leaf_private_email_send')!;
  f.isGroupAllowed.mockResolvedValue(false);
  const invoke = () =>
    send.invoke({ type: 'tool_call', id: 'call-1', name: send.name, args: sendInput }, toolConfig);
  expect((await invoke()).content).toBe('EMAIL_SEND_ACCESS_DENIED');
  expect(f.sendPort.send).not.toHaveBeenCalled();
  f.isGroupAllowed.mockResolvedValue(true);
  jest.mocked(f.port.protectConversation).mockResolvedValue(false);
  expect((await invoke()).content).toBe('EMAIL_SEND_ACCESS_DENIED');
  expect(f.sendPort.send).not.toHaveBeenCalled();
});

it('uses the same draft MCP for saving and modifying, and denies revoked access before writing', async () => {
  const f = writeSetup();
  const draft = f.tools.find((entry) => entry.name === 'leaf_private_email_draft')!;
  for (const operation of ['create', 'update']) {
    const input = {
      operation,
      to: ['customer@example.test'],
      cc: [],
      subject: 'Synthetic',
      text: 'Draft',
      ...(operation === 'update' ? { previous: { uid: 3, uidValidity: 42 } } : {}),
    };
    expect(await draft.invoke(input)).toBe('{"uid":7,"uidValidity":42}');
  }
  expect(f.draftPort.authorizeCreate).toHaveBeenCalled();
  expect(f.draftPort.authorizeUpdate).toHaveBeenCalled();
  expect(f.draftPort.write).toHaveBeenCalledTimes(2);
  f.isGroupAllowed.mockResolvedValue(false);
  expect(
    await draft.invoke({
      operation: 'create',
      to: [],
      cc: [],
      subject: '',
      text: '',
    }),
  ).toBe('EMAIL_DRAFT_ACCESS_DENIED');
  expect(f.draftPort.write).toHaveBeenCalledTimes(2);
});

it('does not advertise write operations without a connected host', () => {
  const base = setup();
  const capabilities = createPrivateEmailCapabilities({
    port: base.port,
    isGroupAllowed: base.isGroupAllowed,
    projectId: 'private-project',
    conversationId: 'conversation',
    groupId: '123',
    maxResultChars: 4096,
  });
  expect(capabilities.resolvers.has(privateEmailDraftCreateCapabilityId)).toBe(false);
  expect(capabilities.resolvers.has(privateEmailDraftUpdateCapabilityId)).toBe(false);
  expect(capabilities.resolvers.has(privateEmailSendCapabilityId)).toBe(false);
});

it.each([{ query: '中文' }, { since: '2026-11-02', before: '2026-11-09' }])(
  'executes the selected search filters through the authorized mailbox port: %j',
  async (filters) => {
    const { tools, port } = setup();
    jest.mocked(port.read).mockResolvedValueOnce({
      ok: true,
      value: { messages: [], truncated: false, uidValidity: '12' },
      source: {
        classification: 'private_personal',
        tenantId: 'tenant',
        ownerUserId: 'user',
        mailboxId: 'mailbox',
        mailboxRevision: 1,
      },
    });
    expect(await tools[0].invoke({ folder: 'INBOX', ...filters })).toContain('messages');
    expect(port.read).toHaveBeenCalledWith(actor, 'mailbox', {
      operation: 'search',
      includeSourceIdentity: true,
      folder: 'INBOX',
      ...filters,
    });
    expect(port.protectConversation).toHaveBeenCalledWith('private-project', 'conversation');
  },
);

it('does not return search results if the bound PMS group is revoked during the read', async () => {
  const { tools, port, isGroupAllowed } = setup();
  jest.mocked(port.read).mockResolvedValueOnce({
    ok: true,
    value: { messages: [], truncated: false },
    source: {
      classification: 'private_personal',
      tenantId: 'tenant',
      ownerUserId: 'user',
      mailboxId: 'mailbox',
      mailboxRevision: 1,
    },
  });
  isGroupAllowed.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  expect(await tools[0].invoke({ folder: 'INBOX', query: '中文' })).toBe('EMAIL_ACCESS_DENIED');
});

it('denies other projects, changed identity and revoked authorization during discovery', async () => {
  const { port, resolvers, isGroupAllowed } = setup();
  const resolve = resolvers.get(privateEmailReadCapabilityId)!;
  await expect(resolve('124')).rejects.toMatchObject({ code: 'LEAF_FEATURE_DENIED' });
  jest
    .mocked(port.resolveContext)
    .mockResolvedValueOnce({ actor: { ...actor, conversationId: 'other' }, mailboxId: 'mailbox' });
  await expect(resolve('123')).rejects.toMatchObject({ code: 'LEAF_FEATURE_DENIED' });
  jest.mocked(port.canUseContext).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await expect(resolve('123')).rejects.toMatchObject({ code: 'LEAF_FEATURE_DENIED' });
  jest
    .mocked(port.resolveContext)
    .mockResolvedValueOnce({ actor, mailboxId: 'mailbox' })
    .mockResolvedValueOnce({ actor: { ...actor, userId: 'other' }, mailboxId: 'mailbox' });
  await expect(resolve('123')).rejects.toMatchObject({ code: 'LEAF_FEATURE_DENIED' });
  isGroupAllowed.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await expect(resolve('123')).rejects.toMatchObject({ code: 'LEAF_FEATURE_DENIED' });
});

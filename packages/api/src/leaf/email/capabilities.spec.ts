import { TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY, toJsonSchema } from '@librechat/agents';
import type { CapabilityRequestLocals } from '../capabilities/request';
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
import {
  installRequestCapabilityScope,
  requireRequestCapabilityScope,
} from '../capabilities/request';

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
    resolveAuthContext: jest.fn().mockResolvedValue({
      tenantId: 'tenant',
      riverUserId: 'user',
      leafUserId: 'leaf-user',
      sessionId: 'session',
    }),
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
      authorizeDispatch: async () => undefined,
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
    expect(toJsonSchema(tools[index].schema)).toMatchObject({
      definitions: { '': { type: 'object' } },
    });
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
  const input = { folder: 'INBOX', uids: ['1', '2'], bodyMaxBytes: 2048, uidValidity: '12' };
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
            to: '',
            cc: '',
            date: '',
            size: 1,
            flags: [],
          },
          body: 'Synthetic excerpt',
          bodyTruncated: true,
          bodyUnavailable: false,
          attachments: [],
          attachmentsTruncated: false,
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

it.each([
  {},
  { uid: '1', uids: ['1'] },
  { uid: '1', bodyMaxBytes: 2048 },
  { uids: ['1'] },
  { uids: ['1', '1'], uidValidity: '12' },
])('rejects ambiguous read selections at the discovered tool boundary: %j', async (selection) => {
  const { tools, port } = setup();
  await expect(tools[1].invoke({ folder: 'INBOX', ...selection })).rejects.toThrow();
  expect(port.read).not.toHaveBeenCalled();
});

it.each([
  ['create', privateEmailDraftCreateCapabilityId],
  ['update', privateEmailDraftUpdateCapabilityId],
] as const)(
  'does not write a %s draft if its Hub permission is revoked during preparation',
  async (operation, id) => {
    const f = writeSetup();
    f.draftPort.resolveOperationId.mockImplementationOnce(async () => {
      f.capabilityScope.resolvers.delete(id);
      return '11111111-1111-4111-8111-111111111111';
    });
    const draft = f.tools.find((entry) => entry.name === 'leaf_private_email_draft')!;
    expect(
      await draft.invoke({
        operation,
        to: [],
        cc: [],
        subject: 'Synthetic',
        text: 'Draft',
        ...(operation === 'update' ? { previous: { uid: 3, uidValidity: 42 } } : {}),
      }),
    ).toBe('EMAIL_DRAFT_ACCESS_DENIED');
    expect(f.draftPort.write).not.toHaveBeenCalled();
  },
);

function writeSetup(allowUpdate = true, hubReadOnly = false) {
  const base = setup();
  const locals: CapabilityRequestLocals = {};
  const capabilityScope = installRequestCapabilityScope(locals, () => undefined);
  const draftPort = {
    authorizeCreate: jest.fn().mockResolvedValue(undefined),
    ...(allowUpdate ? { authorizeUpdate: jest.fn().mockResolvedValue(undefined) } : {}),
    resolveOperationId: jest.fn().mockResolvedValue('11111111-1111-4111-8111-111111111111'),
    write: jest.fn().mockResolvedValue({ ok: true as const, draft: { uid: 7, uidValidity: 42 } }),
  };
  const sendPort = {
    authorize: jest.fn().mockResolvedValue(undefined),
    canUseContext: jest.fn().mockResolvedValue(true),
    bindCapabilityAuthorization: jest.fn(),
    send: jest.fn().mockResolvedValue({ ok: true as const, status: 'sent' as const }),
  };
  return {
    ...base,
    draftPort,
    sendPort,
    capabilityScope,
    locals,
    ...createPrivateEmailCapabilities({
      port: base.port,
      isGroupAllowed: base.isGroupAllowed,
      projectId: 'private-project',
      conversationId: 'conversation',
      groupId: '123',
      maxResultChars: 4096,
      hubReadOnly,
      draftPort,
      sendPort,
      resolvers: capabilityScope.resolvers,
      outbound: capabilityScope.outbound,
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
  const { resolvers, draftPort, sendPort, tools } = writeSetup();
  const draftTool = tools.find((entry) => entry.name === 'leaf_private_email_draft');
  const sendTool = tools.find((entry) => entry.name === 'leaf_private_email_send');
  expect(draftTool?.description).toContain('only when the user explicitly wants it kept unsent');
  expect(draftTool?.description).toContain('use leaf_private_email_send');
  expect(sendTool?.description).toContain('including requests to write or draft an email');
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

it('preserves draft and send authorization while pilot reads require WorkSession', async () => {
  const { resolvers, sendPort, port, tools } = writeSetup(true, true);
  expect(resolvers.has(privateEmailSearchCapabilityId)).toBe(false);
  expect(resolvers.has(privateEmailReadCapabilityId)).toBe(false);
  await expect(resolvers.get(privateEmailDraftCreateCapabilityId)?.('123')).resolves.toMatchObject({
    tool: 'leaf_private_email_draft',
  });
  await expect(resolvers.get(privateEmailSendCapabilityId)?.('123')).resolves.toMatchObject({
    tool: 'leaf_private_email_send',
  });
  const authorize = jest.mocked(sendPort.bindCapabilityAuthorization).mock.calls[0]?.[0];
  await expect(authorize?.()).resolves.toBeUndefined();
  const search = tools.find(({ name }) => name === 'leaf_private_email_search');
  await expect(search?.invoke({ folder: 'INBOX', query: 'test' })).resolves.toBe(
    'EMAIL_ACCESS_DENIED',
  );
  expect(port.read).not.toHaveBeenCalled();
});

it('binds send revalidation to the request Project group', async () => {
  const { sendPort, port } = writeSetup();
  const authorize = jest.mocked(sendPort.bindCapabilityAuthorization).mock.calls[0]?.[0];
  expect(authorize).toEqual(expect.any(Function));
  await expect(authorize?.()).resolves.toBeUndefined();
  expect(port.resolveAuthContext).toHaveBeenCalled();
});

it('rejects send Hub revalidation when the authenticated LEAF identity changes mid-check', async () => {
  const f = writeSetup();
  const authorize = jest.mocked(f.sendPort.bindCapabilityAuthorization).mock.calls[0]?.[0];
  jest
    .mocked(f.port.resolveAuthContext!)
    .mockResolvedValueOnce({
      tenantId: 'tenant',
      riverUserId: 'user',
      leafUserId: 'leaf-user',
      sessionId: 'session',
    })
    .mockResolvedValueOnce({
      tenantId: 'tenant',
      riverUserId: 'other-user',
      leafUserId: 'other-leaf-user',
      sessionId: 'other-session',
    });

  await expect(authorize?.()).rejects.toMatchObject({ code: 'LEAF_FEATURE_DENIED' });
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

it.each([false, true])(
  'executes send through native MCP with the read pilot set to %s',
  async (hubReadOnly) => {
    const { tools, sendPort, port } = writeSetup(true, hubReadOnly);
    const send = tools.find((entry) => entry.name === 'leaf_private_email_send')!;
    const result = await send.invoke(
      { type: 'tool_call', id: 'call-1', name: send.name, args: sendInput },
      toolConfig,
    );
    expect(result.content).toBe('EMAIL_SEND_ACCEPTED\nCRS result unavailable');
    expect(sendPort.send).toHaveBeenCalledWith(
      sendInput,
      {
        toolCall: { id: 'call-1' },
        ...toolConfig,
      },
      expect.any(AbortSignal),
    );
    expect(sendPort.send).toHaveBeenCalledTimes(1);
    expect(port.protectConversation).toHaveBeenCalledWith('private-project', 'conversation');
  },
);

it('describes draft create and update separately and omits an unconnected update host', async () => {
  const f = writeSetup();
  for (const [id, operation] of [
    [privateEmailDraftCreateCapabilityId, 'create'],
    [privateEmailDraftUpdateCapabilityId, 'update'],
  ]) {
    const descriptor = await f.resolvers.get(id)?.('123');
    expect(descriptor).toMatchObject({ id, source: 'private-email:mcp' });
    expect(
      toJsonSchema(f.tools.find((entry) => entry.name === 'leaf_private_email_draft')!.schema),
    ).toMatchObject({
      definitions: {
        '': { properties: { operation: { enum: expect.arrayContaining([operation]) } } },
      },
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
  expect((await invoke()).content).toMatch(/^EMAIL_SEND_ACCESS_DENIED(?:\r?\n|$)/);
  expect(f.sendPort.send).not.toHaveBeenCalled();
  f.isGroupAllowed.mockResolvedValue(true);
  jest.mocked(f.port.protectConversation).mockResolvedValue(false);
  expect((await invoke()).content).toMatch(/^EMAIL_SEND_ACCESS_DENIED(?:\r?\n|$)/);
  expect(f.sendPort.send).not.toHaveBeenCalled();
});

it.each(['scope', 'remove', 'replace', 'group', 'role'] as const)(
  'rejects dispatch when Email send registration or authorization changes: %s',
  async (mode) => {
    const f = writeSetup();
    const authorize = f.sendPort.bindCapabilityAuthorization.mock.calls[0][0];
    await expect(authorize()).resolves.toBeUndefined();

    const replacement = jest.fn().mockResolvedValue({
      id: privateEmailSendCapabilityId,
      revision: 1,
      source: 'replacement',
    });
    if (mode === 'scope') f.locals.leafCapabilityScope = undefined;
    if (mode === 'remove') f.resolvers.delete(privateEmailSendCapabilityId);
    if (mode === 'replace') f.resolvers.set(privateEmailSendCapabilityId, replacement);
    if (mode === 'group') f.isGroupAllowed.mockResolvedValue(false);
    if (mode === 'role') f.sendPort.authorize.mockRejectedValue(new Error('SEND denied'));

    await expect(authorize()).rejects.toThrow();
    expect(replacement).not.toHaveBeenCalled();
    expect(f.sendPort.send).not.toHaveBeenCalled();
  },
);

it.each([false, true])(
  'enforces native draft authorization with the read pilot set to %s',
  async (hubReadOnly) => {
    const f = writeSetup(true, hubReadOnly);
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
  },
);

it.each([
  ['create', privateEmailDraftCreateCapabilityId, privateEmailDraftUpdateCapabilityId],
  ['update', privateEmailDraftUpdateCapabilityId, privateEmailDraftCreateCapabilityId],
] as const)(
  'denies %s when its request scope or Hub capability is no longer valid',
  async (operation, id, otherId) => {
    for (const mode of ['scope', 'remove', 'replace'] as const) {
      const f = writeSetup();
      if (mode === 'scope') f.locals.leafCapabilityScope = undefined;
      if (mode === 'remove') f.capabilityScope.resolvers.delete(id);
      if (mode === 'replace')
        f.capabilityScope.resolvers.set(id, f.capabilityScope.resolvers.get(otherId)!);
      const draft = f.tools.find((entry) => entry.name === 'leaf_private_email_draft')!;
      expect(
        await draft.invoke({
          operation,
          to: [],
          cc: [],
          subject: 'Synthetic',
          text: 'Draft',
          ...(operation === 'update' ? { previous: { uid: 3, uidValidity: 42 } } : {}),
        }),
      ).toBe('EMAIL_DRAFT_ACCESS_DENIED');
      expect(f.draftPort.write).not.toHaveBeenCalled();
    }
  },
);

it('does not advertise write operations without a connected host', () => {
  const base = setup();
  const capabilityScope = installRequestCapabilityScope({}, () => undefined);
  const capabilities = createPrivateEmailCapabilities({
    port: base.port,
    isGroupAllowed: base.isGroupAllowed,
    projectId: 'private-project',
    conversationId: 'conversation',
    groupId: '123',
    maxResultChars: 4096,
    resolvers: capabilityScope.resolvers,
    outbound: capabilityScope.outbound,
  });
  expect(capabilities.resolvers.has(privateEmailDraftCreateCapabilityId)).toBe(false);
  expect(capabilities.resolvers.has(privateEmailDraftUpdateCapabilityId)).toBe(false);
  expect(capabilities.resolvers.has(privateEmailSendCapabilityId)).toBe(false);
});

function scopedReadSetup() {
  const base = setup();
  const locals: Parameters<typeof installRequestCapabilityScope>[0] = {};
  const scope = installRequestCapabilityScope(locals, () => undefined);
  const capabilities = createPrivateEmailCapabilities({
    port: base.port,
    isGroupAllowed: base.isGroupAllowed,
    projectId: 'private-project',
    conversationId: 'conversation',
    groupId: '123',
    maxResultChars: 4096,
    resolvers: scope.resolvers,
    outbound: scope.outbound,
  });
  return { ...base, ...capabilities, scope, locals };
}

it('requires a request-owned Hub for read capabilities', () => {
  const f = scopedReadSetup();
  expect(() =>
    createPrivateEmailCapabilities({
      port: f.port,
      isGroupAllowed: f.isGroupAllowed,
      projectId: 'private-project',
      conversationId: 'conversation',
      groupId: '123',
      maxResultChars: 4096,
      resolvers: f.scope.resolvers,
      outbound: undefined as never,
    }),
  ).toThrow('CAPABILITY_HUB_NOT_AVAILABLE');
});

it('rejects a duplicate write ID before registering any email tools or binding dispatch', () => {
  const f = setup();
  const locals: CapabilityRequestLocals = {};
  expect(() => requireRequestCapabilityScope(locals)).toThrow('CAPABILITY_HUB_NOT_AVAILABLE');
  const scope = installRequestCapabilityScope(locals, () => undefined);
  const existing = jest.fn();
  scope.resolvers.set(privateEmailSendCapabilityId, existing);
  const sender = {
    authorize: jest.fn(),
    canUseContext: jest.fn(),
    bindCapabilityAuthorization: jest.fn(),
    send: jest.fn(),
  };

  expect(() =>
    createPrivateEmailCapabilities({
      port: f.port,
      isGroupAllowed: f.isGroupAllowed,
      projectId: 'private-project',
      conversationId: 'conversation',
      groupId: '123',
      maxResultChars: 4096,
      resolvers: scope.resolvers,
      outbound: scope.outbound,
      sendPort: sender,
    }),
  ).toThrow('CAPABILITY_HUB_REGISTRATION_INVALID');
  expect([...scope.resolvers]).toEqual([[privateEmailSendCapabilityId, existing]]);
  expect(sender.bindCapabilityAuthorization).not.toHaveBeenCalled();
});

it.each(['remove', 'replace', 'resolver', 'revoke'])(
  'denies search before provider when Hub access is %s',
  async (mode) => {
    const f = scopedReadSetup();
    if (mode === 'remove') f.scope.resolvers.delete(privateEmailSearchCapabilityId);
    if (mode === 'replace') f.locals.leafCapabilityScope = undefined;
    if (mode === 'resolver')
      f.scope.resolvers.set(
        privateEmailSearchCapabilityId,
        f.scope.resolvers.get(privateEmailReadCapabilityId)!,
      );
    if (mode === 'revoke') f.isGroupAllowed.mockResolvedValue(false);
    expect(await f.tools[0].invoke({ folder: 'INBOX' })).toBe('EMAIL_ACCESS_DENIED');
    expect(f.port.read).not.toHaveBeenCalled();
  },
);

it.each(['remove', 'replace', 'resolver', 'revoke'])(
  'withholds read results when Hub access is %s during provider read',
  async (mode) => {
    const f = scopedReadSetup();
    jest.mocked(f.port.read).mockImplementationOnce(async () => {
      if (mode === 'remove') f.scope.resolvers.delete(privateEmailReadCapabilityId);
      if (mode === 'replace') f.locals.leafCapabilityScope = undefined;
      if (mode === 'resolver')
        f.scope.resolvers.set(
          privateEmailReadCapabilityId,
          f.scope.resolvers.get(privateEmailSearchCapabilityId)!,
        );
      if (mode === 'revoke') f.isGroupAllowed.mockResolvedValue(false);
      return {
        ok: true,
        value: { folders: ['INBOX'] },
        source: {
          classification: 'private_personal',
          tenantId: 'tenant',
          ownerUserId: 'user',
          mailboxId: 'mailbox',
          mailboxRevision: 1,
        },
      };
    });
    expect(await f.tools[1].invoke({ folder: 'INBOX', uid: '1' })).toBe('EMAIL_ACCESS_DENIED');
    expect(f.port.read).toHaveBeenCalledTimes(1);
  },
);

it('withholds a read when the authenticated identity changes during the provider call', async () => {
  const f = scopedReadSetup();
  jest.mocked(f.port.read).mockImplementationOnce(async () => {
    jest.mocked(f.port.resolveAuthContext!).mockResolvedValue({
      tenantId: 'tenant',
      riverUserId: 'user',
      leafUserId: 'another-leaf-user',
      sessionId: 'session',
    });
    return {
      ok: true,
      value: { folders: ['INBOX'] },
      source: {
        classification: 'private_personal',
        tenantId: 'tenant',
        ownerUserId: 'user',
        mailboxId: 'mailbox',
        mailboxRevision: 1,
      },
    };
  });
  expect(await f.tools[1].invoke({ folder: 'INBOX', uid: '1' })).toBe('EMAIL_ACCESS_DENIED');
});

it('reads the owner mailbox through the registered Hub capability', async () => {
  const f = scopedReadSetup();
  expect(await f.tools[0].invoke({ folder: 'INBOX', query: '中文' })).not.toBe(
    'EMAIL_ACCESS_DENIED',
  );
  expect(f.port.read).toHaveBeenCalledTimes(1);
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

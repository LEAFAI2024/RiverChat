import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY } from '@librechat/agents';
import type { PrivateEmailActor } from './private';
import { createPrivateEmailAssistantDraftTool, registerPrivateEmailDraftTool } from './draftMcp';
import { createPrivateDraftContextOperationResolver } from './draftInvocation';
import { createPrivateEmailDraftWriter } from './draft';

const actor = {
  tenantId: 'tenant',
  userId: 'owner',
  sessionId: 'session',
  surface: 'ai' as const,
  projectId: 'project',
  conversationId: 'conversation',
};
const input = {
  operation: 'create' as const,
  to: [],
  cc: [],
  subject: 'Draft',
  text: 'Synthetic content',
};
const operationId = '5ba66f5d-f41c-476e-97fa-3f5d457ff1a8';

async function setup() {
  const server = new McpServer({ name: 'test', version: '1.0.0' });
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  const resolveContext = jest.fn().mockResolvedValue({ actor, mailboxId: 'mailbox' });
  const resolveOperationId = jest.fn().mockResolvedValue(operationId);
  const write = jest.fn().mockResolvedValue({ ok: true, draft: { uid: 7, uidValidity: 42 } });
  registerPrivateEmailDraftTool(server, { resolveContext, resolveOperationId, write });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return { server, client, resolveContext, resolveOperationId, write };
}

it('registers a writable, non-sending tool and uses server-owned mailbox context', async () => {
  const f = await setup();
  try {
    const list = await f.client.listTools();
    expect(list.tools).toEqual([
      expect.objectContaining({
        name: 'private_email_draft',
        description: expect.stringContaining('only when the user explicitly wants it kept unsent'),
        annotations: expect.objectContaining({ readOnlyHint: false, destructiveHint: false }),
      }),
    ]);
    expect(list.tools[0].description).toContain('does not assess CRS or send email');
    const result = await f.client.callTool({ name: 'private_email_draft', arguments: input });
    expect(result.content).toEqual([{ type: 'text', text: '{"uid":7,"uidValidity":42}' }]);
    expect(f.write).toHaveBeenCalledWith(
      actor,
      'mailbox',
      { ...input, operationId },
      expect.any(AbortSignal),
    );
    expect(f.resolveOperationId).toHaveBeenCalledWith({ actor, mailboxId: 'mailbox' }, 'create');
  } finally {
    await f.client.close();
    await f.server.close();
  }
});

it('denies a missing private conversation before writing', async () => {
  const f = await setup();
  try {
    f.resolveContext.mockResolvedValue({
      actor: { ...actor, conversationId: null },
      mailboxId: 'mailbox',
    });
    const result = await f.client.callTool({ name: 'private_email_draft', arguments: input });
    expect(result.isError).toBe(true);
    expect(result.content).toEqual([{ type: 'text', text: 'EMAIL_DRAFT_ACCESS_DENIED' }]);
    expect(f.write).not.toHaveBeenCalled();
  } finally {
    await f.client.close();
    await f.server.close();
  }
});

it.each([
  { ...input, operation: 'update' },
  { ...input, previous: { uid: 7, uidValidity: 42 } },
])('rejects invalid operation/previous combinations before writing', async (arguments_) => {
  const f = await setup();
  try {
    const result = await f.client.callTool({ name: 'private_email_draft', arguments: arguments_ });
    expect(result.isError).toBe(true);
    expect(f.write).not.toHaveBeenCalled();
    expect(f.resolveOperationId).not.toHaveBeenCalled();
  } finally {
    await f.client.close();
    await f.server.close();
  }
});

it('passes the update identity through the server-owned operation and writer', async () => {
  const f = await setup();
  try {
    const result = await f.client.callTool({
      name: 'private_email_draft',
      arguments: { ...input, operation: 'update', previous: { uid: 7, uidValidity: 42 } },
    });
    expect(result.isError).not.toBe(true);
    expect(f.resolveOperationId).toHaveBeenCalledWith({ actor, mailboxId: 'mailbox' }, 'update');
    expect(f.write).toHaveBeenCalledWith(
      actor,
      'mailbox',
      {
        ...input,
        operation: 'update',
        previous: { uid: 7, uidValidity: 42 },
        operationId,
      },
      expect.any(AbortSignal),
    );
  } finally {
    await f.client.close();
    await f.server.close();
  }
});

it('does not disclose malformed receipts or provider errors', async () => {
  const f = await setup();
  try {
    f.write.mockResolvedValueOnce({
      ok: true,
      draft: { uid: 7, uidValidity: 42, secret: 'private' },
    });
    f.write.mockRejectedValueOnce(new Error('private provider diagnostic'));
    for (let i = 0; i < 2; i++) {
      const result = await f.client.callTool({ name: 'private_email_draft', arguments: input });
      expect(result.isError).toBe(true);
      expect(result.content).toEqual([{ type: 'text', text: 'EMAIL_DRAFT_FAILED' }]);
    }
  } finally {
    await f.client.close();
    await f.server.close();
  }
});

it('checks the private conversation and permission before and after the draft write', async () => {
  const port = {
    resolveOperationId: jest.fn().mockResolvedValue(operationId),
    canUseContext: jest.fn().mockResolvedValue(true),
    protectConversation: jest.fn().mockResolvedValue(true),
    resolveContext: jest.fn().mockResolvedValue({ actor, mailboxId: 'mailbox' }),
    write: jest.fn().mockResolvedValue({ ok: true as const, draft: { uid: 7, uidValidity: 42 } }),
  };
  const authorize = jest.fn().mockResolvedValue(undefined);
  const assistant = createPrivateEmailAssistantDraftTool(
    port,
    'project',
    'conversation',
    authorize,
  );
  await expect(assistant.invoke(input)).resolves.toBe('{"uid":7,"uidValidity":42}');
  expect(port.write).toHaveBeenCalledWith(
    actor,
    'mailbox',
    { ...input, operationId },
    expect.any(AbortSignal),
  );
  expect(authorize.mock.calls.length).toBeGreaterThanOrEqual(4);
  port.canUseContext.mockReset().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  port.write.mockClear();
  await expect(assistant.invoke(input)).resolves.toBe('EMAIL_DRAFT_ACCESS_DENIED');
  expect(port.write).not.toHaveBeenCalled();
});

it('denies draft execution before allocating an operation when the privacy barrier fails', async () => {
  const port = {
    resolveOperationId: jest.fn(),
    canUseContext: jest.fn().mockResolvedValue(true),
    protectConversation: jest.fn().mockResolvedValue(false),
    resolveContext: jest.fn(),
    write: jest.fn(),
  };
  const assistant = createPrivateEmailAssistantDraftTool(
    port,
    null,
    'conversation',
    async () => {},
  );
  await expect(assistant.invoke(input)).resolves.toBe('EMAIL_DRAFT_ACCESS_DENIED');
  expect(port.resolveContext).not.toHaveBeenCalled();
  expect(port.resolveOperationId).not.toHaveBeenCalled();
  expect(port.write).not.toHaveBeenCalled();
});

it('binds draft retries to the actual SDK tool call and trusted execution scope', async () => {
  const resolveOperationId = createPrivateDraftContextOperationResolver(
    Buffer.alloc(32, 1),
    async () => true,
  );
  const port = {
    resolveOperationId,
    canUseContext: jest.fn().mockResolvedValue(true),
    protectConversation: jest.fn().mockResolvedValue(true),
    resolveContext: jest.fn().mockResolvedValue({ actor, mailboxId: 'mailbox' }),
    write: jest.fn().mockResolvedValue({ ok: true, draft: { uid: 7, uidValidity: 42 } }),
  };
  const assistant = createPrivateEmailAssistantDraftTool(
    port,
    'project',
    'conversation',
    async () => {},
  );
  const options = {
    configurable: { [TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY]: JSON.stringify(['response', 5]) },
  };
  const call = (id: string) =>
    assistant.invoke({ type: 'tool_call', id, name: assistant.name, args: input }, options);
  const first = await call('call-1');
  expect(first.content).toBe('{"uid":7,"uidValidity":42}');
  await call('call-1');
  await call('call-2');
  const ids = port.write.mock.calls.map((args) => args[2].operationId);
  expect(ids[0]).toEqual(ids[1]);
  expect(ids[2]).not.toEqual(ids[0]);
  expect(ids[0]).toMatch(/^[a-f0-9-]{36}$/);
});

it('propagates MCP cancellation to the pending draft write', async () => {
  const f = await setup();
  const controller = new AbortController();
  let writingStarted!: () => void;
  let writerCancelled!: () => void;
  const started = new Promise<void>((resolve) => {
    writingStarted = resolve;
  });
  const cancelled = new Promise<void>((resolve) => {
    writerCancelled = resolve;
  });
  const dispatch = jest.fn();
  f.write.mockImplementationOnce(async (_actor, _mailbox, _draft, signal: AbortSignal) => {
    writingStarted();
    await new Promise<void>((resolve) => {
      if (signal.aborted) return resolve();
      signal.addEventListener('abort', () => resolve(), { once: true });
    });
    if (!signal.aborted) dispatch();
    writerCancelled();
    return { ok: false, code: 'EMAIL_DRAFT_CANCELLED' };
  });
  try {
    const pending = f.client.callTool(
      { name: 'private_email_draft', arguments: input },
      undefined,
      { signal: controller.signal },
    );
    const rejected = pending.then(
      () => false,
      () => true,
    );
    await started;
    controller.abort();
    expect(await rejected).toBe(true);
    await cancelled;
    expect(dispatch).not.toHaveBeenCalled();
  } finally {
    await f.client.close();
    await f.server.close();
  }
});

it('withholds a successful receipt if permission is revoked during writing', async () => {
  const port = {
    resolveOperationId: jest.fn().mockResolvedValue(operationId),
    canUseContext: jest.fn().mockResolvedValue(true),
    protectConversation: jest.fn().mockResolvedValue(true),
    resolveContext: jest.fn().mockResolvedValue({ actor, mailboxId: 'mailbox' }),
    write: jest.fn().mockImplementation(async () => {
      port.canUseContext.mockResolvedValue(false);
      return { ok: true as const, draft: { uid: 7, uidValidity: 42 } };
    }),
  };
  const assistant = createPrivateEmailAssistantDraftTool(
    port,
    'project',
    'conversation',
    async () => {},
  );
  await expect(assistant.invoke(input)).resolves.toBe('EMAIL_DRAFT_ACCESS_DENIED');
  expect(port.write).toHaveBeenCalledTimes(1);
});

it('propagates assistant cancellation through the MCP client to the writer', async () => {
  const controller = new AbortController();
  let writingStarted!: () => void;
  let writerCancelled!: () => void;
  const started = new Promise<void>((resolve) => {
    writingStarted = resolve;
  });
  const cancelled = new Promise<void>((resolve) => {
    writerCancelled = resolve;
  });
  const port = {
    resolveOperationId: jest.fn().mockResolvedValue(operationId),
    canUseContext: jest.fn().mockResolvedValue(true),
    protectConversation: jest.fn().mockResolvedValue(true),
    resolveContext: jest.fn().mockResolvedValue({ actor, mailboxId: 'mailbox' }),
    write: jest.fn(async (_actor, _mailbox, _draft, signal: AbortSignal) => {
      writingStarted();
      await new Promise<void>((resolve) => {
        if (signal.aborted) return resolve();
        signal.addEventListener('abort', () => resolve(), { once: true });
      });
      writerCancelled();
      return { ok: false as const, code: 'EMAIL_DRAFT_CANCELLED' };
    }),
  };
  const assistant = createPrivateEmailAssistantDraftTool(
    port,
    'project',
    'conversation',
    async () => {},
  );
  const pending = assistant.invoke(input, { signal: controller.signal }).catch(() => undefined);
  await started;
  controller.abort();
  await cancelled;
  await pending;
  expect(port.write).toHaveBeenCalledTimes(1);
});

it('cancels an assistant draft before the real writer dispatches', async () => {
  const controller = new AbortController();
  let ready!: () => void;
  let resume!: () => void;
  const started = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const proceed = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const dispatch = jest.fn();
  let released!: () => void;
  const cleanup = new Promise<void>((resolve) => {
    released = resolve;
  });
  const releaseBeforeDispatch = jest.fn(async () => {
    released();
  });
  const writer = createPrivateEmailDraftWriter({
    authorize: async () => ({
      tenantId: 'tenant',
      userId: 'owner',
      sessionId: 'a'.repeat(64),
      projectId: 'project',
      conversationId: 'conversation',
      mailboxId: 'mailbox',
      mailboxRevision: 1,
    }),
    reserve: async () => ({ status: 'acquired' }),
    releaseBeforeDispatch,
    complete: async () => {},
    save: async (_scope, _input, markDispatched) => {
      ready();
      await proceed;
      markDispatched();
      dispatch();
      return { uid: 7, uidValidity: 42 };
    },
  });
  const port = {
    resolveOperationId: async () => operationId,
    canUseContext: async () => true,
    protectConversation: async () => true,
    resolveContext: async () => ({ actor, mailboxId: 'mailbox' }),
    write: async (
      _actor: PrivateEmailActor,
      _mailbox: string,
      value: unknown,
      signal: AbortSignal,
    ) => writer(value, signal),
  };
  const assistant = createPrivateEmailAssistantDraftTool(
    port,
    'project',
    'conversation',
    async () => {},
  );
  const pending = assistant.invoke(input, { signal: controller.signal }).catch(() => undefined);
  await started;
  controller.abort();
  await new Promise<void>((resolve) => setImmediate(resolve));
  resume();
  await pending;
  await cleanup;
  expect(dispatch).not.toHaveBeenCalled();
  expect(releaseBeforeDispatch).toHaveBeenCalledTimes(1);
});

it('rejects a model-provided operation ID before writing', async () => {
  const f = await setup();
  try {
    const result = await f.client.callTool({
      name: 'private_email_draft',
      arguments: { ...input, operationId: 'b63eddac-25cd-4246-8752-28617b02eff9' },
    });
    expect(result.isError).toBe(true);
    expect(f.write).not.toHaveBeenCalled();
    expect(f.resolveOperationId).not.toHaveBeenCalled();
  } finally {
    await f.client.close();
    await f.server.close();
  }
});

it('rejects an unavailable server-owned operation ID before writing', async () => {
  const f = await setup();
  try {
    f.resolveOperationId.mockResolvedValue('not-an-id');
    const result = await f.client.callTool({ name: 'private_email_draft', arguments: input });
    expect(result.isError).toBe(true);
    expect(f.write).not.toHaveBeenCalled();
  } finally {
    await f.client.close();
    await f.server.close();
  }
});

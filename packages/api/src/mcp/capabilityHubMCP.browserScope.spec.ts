import type { CapabilityHubMCPRuntime } from './capabilityHubRuntime';
import type { CapabilityBinding } from './capabilityHub';
import { buildCapabilityHubBrowserCatalog, callCapabilityHubMCPTool } from './capabilityHubMCP';

const binding = {
  id: 'rc.browser.session.read',
  operation: 'browser_status',
  sourceRef: 'source',
} as CapabilityBinding;

function fixture(source: 'browser_ui' | 'chat') {
  const authorize = jest.fn(async (request: { runId?: string; sessionId?: string }) => {
    if (request.runId !== 'owned-browser-run' || request.sessionId !== 'owned-session') {
      throw new Error('CAPABILITY_CONTEXT_REQUIRED');
    }
    return { request: { capabilityId: binding.id, action: 'read' }, grant: 'verified-grant' };
  });
  const runtime = {
    runId: 'owned-browser-run',
    browserRunSource: source,
    authorize,
    recordOutcome: jest.fn().mockResolvedValue(undefined),
  } as unknown as CapabilityHubMCPRuntime;
  const dispatch = jest.fn().mockResolvedValue({ status: 'running' });
  const call = (sessionId: string) =>
    callCapabilityHubMCPTool({
      runtime,
      serverName: 'Browser',
      serverConfig: {} as never,
      operation: 'browser_status',
      arguments: { session_id: sessionId },
      runId: 'chat-generation-run',
      binding,
      bindings: [binding],
      dispatch,
    });
  return { call, authorize, dispatch };
}

it('uses the authenticated UI browser run across new chat generations', async () => {
  const f = fixture('browser_ui');
  await expect(f.call('owned-session')).resolves.toEqual({ status: 'running' });
  expect(f.authorize).toHaveBeenCalledWith(
    expect.objectContaining({ runId: 'owned-browser-run', sessionId: 'owned-session' }),
  );
  expect(f.dispatch).toHaveBeenCalledTimes(1);
});

it('still rejects a mismatched session before dispatch', async () => {
  const f = fixture('browser_ui');
  await expect(f.call('another-session')).rejects.toThrow('CAPABILITY_CONTEXT_REQUIRED');
  expect(f.dispatch).not.toHaveBeenCalled();
});

it('does not replace a generation-owned run identity', async () => {
  const f = fixture('chat');
  await expect(f.call('owned-session')).rejects.toThrow('CAPABILITY_CONTEXT_REQUIRED');
  expect(f.authorize).toHaveBeenCalledWith(
    expect.objectContaining({ runId: 'chat-generation-run' }),
  );
  expect(f.dispatch).not.toHaveBeenCalled();
});

it.each([
  ['browser_snapshot', { session_id: 'owned-session', observation: { mode: 'title' } }],
  [
    'browser_snapshot',
    {
      session_id: 'owned-session',
      observation: { mode: 'full', target: { role: 'table', name: 'Orders' } },
    },
  ],
  [
    'browser_act',
    {
      session_id: 'owned-session',
      action_id: 'action-1',
      action: { kind: 'click' },
      observation: { mode: 'none' },
    },
  ],
])('dispatches parsed %s observation arguments unchanged', async (operation, args) => {
  const actionBinding = { ...binding, operation } as CapabilityBinding;
  const authorize = jest.fn().mockResolvedValue({
    request: { capabilityId: actionBinding.id, action: 'read' },
    grant: 'verified-grant',
  });
  const runtime = {
    runId: 'owned-browser-run',
    browserRunSource: 'browser_ui',
    authorize,
    recordOutcome: jest.fn().mockResolvedValue(undefined),
  } as unknown as CapabilityHubMCPRuntime;
  const dispatch = jest.fn().mockResolvedValue({ isError: false });

  await expect(
    callCapabilityHubMCPTool({
      runtime,
      serverName: 'Browser',
      serverConfig: {} as never,
      operation,
      arguments: JSON.stringify(args),
      runId: 'chat-generation-run',
      binding: actionBinding,
      bindings: [actionBinding],
      dispatch,
    }),
  ).resolves.toEqual({ isError: false });

  expect(authorize).toHaveBeenCalledTimes(1);
  expect(dispatch).toHaveBeenCalledWith(
    expect.objectContaining({
      operation,
      arguments: args,
      capabilityGrant: 'verified-grant',
    }),
  );
});

it.each(['browser_ui', 'chat', 'another-source'])(
  'publishes current session context only for its exact UI-owned source (%s)',
  async (scope) => {
    const bindings = [
      { ...binding, sourceRevision: 'revision-1' },
      { ...binding, operation: 'browser_close', sourceRevision: 'revision-1' },
    ];
    const runtime = {
      browserRunSource: scope === 'chat' ? 'chat' : 'browser_ui',
      discover: jest.fn().mockResolvedValue(bindings),
      getActiveViewerSession: () => ({
        sourceRef: scope === 'another-source' ? 'other-source' : 'source',
        sessionId: 'current-owned-session',
      }),
    } as unknown as CapabilityHubMCPRuntime;
    const catalog = await buildCapabilityHubBrowserCatalog({
      runtime,
      serverName: 'Browser',
      serverConfig: {} as never,
      manifest: {
        sourceRevision: 'revision-1',
        tools: [
          {
            name: 'browser_status',
            description: 'Read browser status.',
            inputSchema: { type: 'object', properties: { session_id: { type: 'string' } } },
          },
        ],
      },
    });
    const description = Object.values(catalog)[0].function.description;
    if (scope === 'browser_ui') expect(description).toContain('current-owned-session');
    else expect(description).not.toContain('current-owned-session');
  },
);

it.each(['browser_snapshot', 'browser_act'])(
  'preserves the observation schema from the Engine %s manifest revision',
  async (operation) => {
    const observationSchema = {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['full', 'title', 'none'] },
        target: {
          type: 'object',
          properties: {
            role: {
              type: 'string',
              enum: ['main', 'dialog', 'region', 'form', 'table', 'list', 'navigation'],
            },
            name: { type: 'string', minLength: 1, maxLength: 256 },
          },
          required: ['role', 'name'],
          additionalProperties: false,
        },
      },
      required: ['mode'],
      additionalProperties: false,
    };
    const sourceRevision = '12d209a66be9573c9b6c09e0991b0876a89127ec';
    const operationBinding = {
      ...binding,
      ...(operation === 'browser_act' && {
        id: 'rc.browser.page.action',
        actionMap: { click: 'rc.browser.page.click' },
      }),
      operation,
      sourceRevision,
    };
    const bindings = [
      operationBinding,
      {
        ...binding,
        id: 'rc.browser.session.close',
        operation: 'browser_close',
        sourceRevision,
      },
    ];
    const runtime = {
      browserRunSource: 'browser_ui',
      discover: jest.fn().mockResolvedValue(bindings),
      getActiveViewerSession: () => undefined,
    } as unknown as CapabilityHubMCPRuntime;
    const actionSchema = {
      oneOf: [
        {
          type: 'object',
          properties: { kind: { type: 'string', const: 'navigate' } },
          required: ['kind'],
        },
        {
          type: 'object',
          properties: { kind: { type: 'string', const: 'click' } },
          required: ['kind'],
        },
      ],
    };

    const catalog = await buildCapabilityHubBrowserCatalog({
      runtime,
      serverName: 'Browser',
      serverConfig: {} as never,
      manifest: {
        sourceRevision,
        tools: [
          {
            name: operation,
            description: 'Read a Browser observation.',
            inputSchema: {
              type: 'object',
              properties: {
                session_id: { type: 'string' },
                ...(operation === 'browser_act' && {
                  action_id: { type: 'string' },
                  action: actionSchema,
                }),
                observation: observationSchema,
              },
              required:
                operation === 'browser_act'
                  ? ['session_id', 'action_id', 'action']
                  : ['session_id'],
              additionalProperties: false,
            },
          },
        ],
      },
    });

    const parameters = Object.values(catalog)[0]?.function.parameters;
    expect(parameters?.properties).toMatchObject({ observation: observationSchema });
    expect(parameters?.required).toEqual(
      operation === 'browser_act' ? ['session_id', 'action_id', 'action'] : ['session_id'],
    );
    if (operation === 'browser_act') {
      expect(parameters?.properties?.action).toMatchObject({
        oneOf: [
          expect.objectContaining({ properties: { kind: { type: 'string', enum: ['click'] } } }),
        ],
      });
    }
  },
);

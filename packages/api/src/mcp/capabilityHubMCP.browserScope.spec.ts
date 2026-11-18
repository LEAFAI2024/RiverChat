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

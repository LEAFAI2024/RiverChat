import type { CapabilityHubMCPRuntime } from './capabilityHubRuntime';
import type { CapabilityBinding } from './capabilityHub';
import { callCapabilityHubMCPTool } from './capabilityHubMCP';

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

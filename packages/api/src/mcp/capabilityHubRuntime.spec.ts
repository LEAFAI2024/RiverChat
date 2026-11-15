import type { CapabilityHubPort } from './capabilityHub';
import { getOrCreateCapabilityHubMCPRuntime } from './capabilityHubRuntime';
import { finishCapabilityHubJob } from './lifecycle';

describe('job-owned Capability Hub runtime', () => {
  it('reuses the same Browser runtime when an Agent resumes after asking the user', async () => {
    const controller = new AbortController();
    const response = { once: jest.fn() };
    const locals = {
      capabilityHubPort: {} as CapabilityHubPort,
      capabilityHubSourceRevisionResolver: () => ({ sourceRevision: 'revision-1' }),
      capabilityHubCleanupSignalFactory: () => new AbortController().signal,
    };
    const owner = {
      requestId: 'initial-request',
      tenantId: 'tenant-a',
      actorId: 'user-a',
      actorKind: 'user' as const,
      runId: 'generation-a',
      source: 'chat' as const,
      conversationId: 'conversation-a',
      signal: controller.signal,
      jobOwned: true,
    };

    const initial = getOrCreateCapabilityHubMCPRuntime({
      ...owner,
      locals,
      response,
    });
    const resumed = getOrCreateCapabilityHubMCPRuntime(owner);

    expect(initial).toBeDefined();
    expect(resumed).toBe(initial);
    expect(response.once).not.toHaveBeenCalled();

    await finishCapabilityHubJob(controller.signal, 'completed');

    const sameSignalAfterTerminal = getOrCreateCapabilityHubMCPRuntime(owner);
    expect(sameSignalAfterTerminal).toBeUndefined();
  });

  it('does not attach another runtime to a different generation owner', async () => {
    const controller = new AbortController();
    const owner = {
      requestId: 'initial-request',
      tenantId: 'tenant-a',
      actorId: 'user-a',
      actorKind: 'user' as const,
      runId: 'generation-b',
      source: 'chat' as const,
      signal: controller.signal,
      jobOwned: true,
    };
    const locals = {
      capabilityHubPort: {} as CapabilityHubPort,
      capabilityHubSourceRevisionResolver: () => ({ sourceRevision: 'revision-1' }),
      capabilityHubCleanupSignalFactory: () => new AbortController().signal,
    };

    expect(getOrCreateCapabilityHubMCPRuntime({ ...owner, locals })).toBeDefined();
    expect(
      getOrCreateCapabilityHubMCPRuntime({
        ...owner,
        signal: new AbortController().signal,
      }),
    ).toBeUndefined();
    expect(
      getOrCreateCapabilityHubMCPRuntime({ ...owner, tenantId: 'tenant-b', locals }),
    ).toBeUndefined();

    await finishCapabilityHubJob(controller.signal, 'cancelled');
  });
});

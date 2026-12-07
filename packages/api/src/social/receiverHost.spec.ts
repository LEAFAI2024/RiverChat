import { createAgentReceiverHost } from './receiverHost';

function setup(enabled = true) {
  const selectors: Array<{ tenantId: string; agentId: string }> = [];
  const receivers = new Map<string, { start: jest.Mock; stop: jest.Mock; isReady: jest.Mock }>();
  const input = {
    env: {
      SOCIAL_OPENIM_AGENT_RECEIVERS_ENABLED: enabled ? 'true' : 'false',
      SOCIAL_TENANT_ID: 'tenant-a',
    },
    getConfig: jest.fn(async () => ({
      config: { leafAgentMessaging: { reconcileIntervalMs: 30000 } },
    })),
    listAgents: jest.fn(async (tenantId: string) => [
      { id: 'staff', tenantId },
      { id: 'marketing', tenantId },
      { id: 'sales', tenantId },
    ]),
    ensureIdentity: jest.fn(async (selector: { tenantId: string; agentId: string }) => {
      selectors.push(selector);
    }),
    getAddress: jest.fn(async ({ hubAddress }: { tenantId: string; hubAddress: string }) =>
      hubAddress === 'agent:staff'
        ? {
            status: 'found',
            record: {
              status: 'active',
              hubAddress,
              openIMUserId: 'openim-staff',
            },
          }
        : { status: 'not_found' },
    ),
    getSession: jest.fn(),
    processPointer: jest.fn(),
    processDirectMessage: jest.fn(),
    inTenantScope: async <T>(_tenantId: string, run: () => Promise<T>): Promise<T> => run(),
    getPeer: jest.fn(async (_tenantId: string, agentId: string) =>
      agentId === 'staff' ? { agentId, openIMUserId: 'openim-staff' } : null,
    ),
    createStore: jest.fn(() => ({
      listPending: jest.fn(),
      complete: jest.fn(),
    })),
    spawn: jest.fn(),
    registerCleanup: jest.fn(),
    onError: jest.fn(),
    onStatus: jest.fn(),
    createReceiver: jest.fn(({ agentId }: { tenantId: string; agentId: string }) => {
      const receiver = {
        start: jest.fn(async () => undefined),
        stop: jest.fn(async () => undefined),
        isReady: jest.fn(() => true),
      };
      receivers.set(agentId, receiver);
      return receiver;
    }),
  };
  return { host: createAgentReceiverHost(input), input, selectors, receivers };
}

it('registers every saved Agent under the configured tenant and reuses valid identities', async () => {
  const s = setup();
  const lifecycle = await s.host.startSocialOpenIMAgentReceivers();
  try {
    expect(s.input.getConfig).toHaveBeenCalledTimes(1);
    expect(s.input.listAgents).toHaveBeenCalledWith('tenant-a');
    expect(s.input.createReceiver.mock.calls.map(([selector]) => selector)).toEqual([
      { tenantId: 'tenant-a', agentId: 'staff' },
      { tenantId: 'tenant-a', agentId: 'marketing' },
      { tenantId: 'tenant-a', agentId: 'sales' },
    ]);
    expect(s.selectors).toEqual([
      { tenantId: 'tenant-a', agentId: 'marketing' },
      { tenantId: 'tenant-a', agentId: 'sales' },
    ]);
    expect(lifecycle?.isReady()).toBe(true);
  } finally {
    await lifecycle?.stop();
  }
});

it('does not query identity or inventory while native receivers are disabled', async () => {
  const s = setup(false);
  expect(await s.host.startSocialOpenIMAgentReceivers()).toBeNull();
  expect(s.input.getConfig).not.toHaveBeenCalled();
  expect(s.input.listAgents).not.toHaveBeenCalled();
  expect(s.input.createReceiver).not.toHaveBeenCalled();
});

it('reports malformed tenant configuration without starting receivers', async () => {
  const s = setup();
  s.input.env.SOCIAL_TENANT_ID = ' tenant-a';
  await expect(s.host.startSocialOpenIMAgentReceivers()).rejects.toThrow(
    'SOCIAL_OPENIM_AGENT_RECEIVER_CONFIG_INVALID',
  );
  expect(s.input.onError).toHaveBeenNthCalledWith(
    1,
    'OPENIM_AGENT_RECEIVER_STAGE_CONFIG_VALIDATION',
  );
  expect(s.input.onError).toHaveBeenNthCalledWith(2, 'SOCIAL_OPENIM_AGENT_RECEIVER_CONFIG_INVALID');
  expect(s.input.listAgents).not.toHaveBeenCalled();
  expect(s.input.createReceiver).not.toHaveBeenCalled();
});

it('reports config loading stage without exposing rejected error text', async () => {
  const s = setup();
  s.input.getConfig.mockRejectedValue(new Error('TOKEN=private-config-secret'));
  await expect(s.host.startSocialOpenIMAgentReceivers()).rejects.toThrow(
    'TOKEN=private-config-secret',
  );
  expect(s.input.onError.mock.calls).toEqual([
    ['OPENIM_AGENT_RECEIVER_STAGE_CONFIG_LOAD'],
    ['OPENIM_AGENT_RECEIVER_START_FAILED'],
  ]);
  expect(JSON.stringify(s.input.onError.mock.calls)).not.toContain('private-config-secret');
  expect(s.input.listAgents).not.toHaveBeenCalled();
});

it('rejects missing or out-of-range reconciliation config before loading Agent inventory', async () => {
  const s = setup();
  s.input.getConfig.mockResolvedValue({
    config: { leafAgentMessaging: { reconcileIntervalMs: 0 } },
  });
  await expect(s.host.startSocialOpenIMAgentReceivers()).rejects.toThrow(
    'OPENIM_AGENT_RECEIVER_CONFIG_INVALID',
  );
  expect(s.input.onError.mock.calls).toEqual([
    ['OPENIM_AGENT_RECEIVER_STAGE_CONFIG_VALIDATION'],
    ['OPENIM_AGENT_RECEIVER_CONFIG_INVALID'],
  ]);
  expect(s.input.listAgents).not.toHaveBeenCalled();
  expect(s.input.createReceiver).not.toHaveBeenCalled();
});

it('reports lifecycle startup stage without exposing cleanup error text', async () => {
  const s = setup();
  s.input.registerCleanup.mockImplementation(() => {
    throw new Error('PRIVATE-TENANT-DETAIL');
  });
  await expect(s.host.startSocialOpenIMAgentReceivers()).rejects.toThrow('PRIVATE-TENANT-DETAIL');
  expect(s.input.onError.mock.calls).toEqual([
    ['OPENIM_AGENT_RECEIVER_STAGE_LIFECYCLE_START'],
    ['OPENIM_AGENT_RECEIVER_START_FAILED'],
  ]);
  expect(JSON.stringify(s.input.onError.mock.calls)).not.toContain('PRIVATE-TENANT-DETAIL');
});

it('distinguishes per-Agent receiver start and preserves only a whitelisted failure code', async () => {
  const s = setup();
  s.input.listAgents.mockResolvedValue([
    { id: 'staff', tenantId: 'tenant-a' },
    { id: 'marketing', tenantId: 'tenant-a' },
  ]);
  s.input.createReceiver.mockImplementation(({ agentId }) => ({
    start: jest.fn(async () => {
      throw new Error(
        agentId === 'staff'
          ? 'OPENIM_AGENT_RECEIVER_START_TIMEOUT'
          : 'OPENIM SDK TOKEN PRIVATE-DETAIL',
      );
    }),
    stop: jest.fn(async () => undefined),
    isReady: jest.fn(() => false),
  }));
  const lifecycle = await s.host.startSocialOpenIMAgentReceivers();
  try {
    expect(s.input.onError.mock.calls).toEqual([
      ['OPENIM_AGENT_RECEIVER_STAGE_AGENT_START'],
      ['OPENIM_AGENT_RECEIVER_START_TIMEOUT'],
      ['OPENIM_AGENT_RECEIVER_STAGE_AGENT_START'],
      ['OPENIM_AGENT_RECEIVER_START_FAILED'],
    ]);
    expect(JSON.stringify(s.input.onError.mock.calls)).not.toContain('PRIVATE-DETAIL');
    expect(lifecycle?.isReady()).toBe(false);
  } finally {
    await lifecycle?.stop();
  }
});

it('uses the configured interval to discover an Agent added after startup', async () => {
  jest.useFakeTimers();
  const s = setup();
  s.input.getConfig.mockResolvedValue({
    config: { leafAgentMessaging: { reconcileIntervalMs: 1000 } },
  });
  const lifecycle = await s.host.startSocialOpenIMAgentReceivers();
  try {
    expect(s.receivers.has('marketing')).toBe(true);
    s.input.listAgents.mockResolvedValue([
      { id: 'staff', tenantId: 'tenant-a' },
      { id: 'marketing', tenantId: 'tenant-a' },
      { id: 'sales', tenantId: 'tenant-a' },
      { id: 'finance', tenantId: 'tenant-a' },
    ]);
    await jest.advanceTimersByTimeAsync(999);
    expect(s.receivers.has('finance')).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    expect(s.receivers.has('finance')).toBe(true);
    expect(lifecycle?.isReady()).toBe(true);
  } finally {
    await lifecycle?.stop();
    jest.useRealTimers();
  }
});

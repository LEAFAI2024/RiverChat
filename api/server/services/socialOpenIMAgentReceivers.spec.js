const mockStart = jest.fn();
const mockStop = jest.fn();
const mockCreateSupervisor = jest.fn();
const mockRegisterShutdownTask = jest.fn();
const mockCreateSession = jest.fn();
const mockProcessPointer = jest.fn();

jest.mock('@librechat/api', () => ({
  createOpenIMAgentReceiverSupervisor: (...args) => mockCreateSupervisor(...args),
  registerShutdownTask: (...args) => mockRegisterShutdownTask(...args),
}));
jest.mock('@librechat/data-schemas', () => ({ logger: { error: jest.fn(), info: jest.fn() } }));
jest.mock('./socialAgents', () => ({
  createOpenIMSessionForSavedAgent: (...args) => mockCreateSession(...args),
  runHubMessageForSavedAgent: (...args) => mockProcessPointer(...args),
}));

const {
  startSocialOpenIMAgentReceivers,
  startSocialOpenIMAgentReceiversAfterReadiness,
} = require('./socialOpenIMAgentReceivers');

describe('startSocialOpenIMAgentReceivers', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCreateSupervisor.mockReturnValue({
      start: mockStart,
      stop: mockStop,
      isReady: () => true,
    });
  });

  it('leaves the receiver disabled unless explicitly enabled', async () => {
    await expect(startSocialOpenIMAgentReceivers({})).resolves.toBeNull();
    expect(mockCreateSupervisor).not.toHaveBeenCalled();
  });

  it('starts configured saved Agent receivers and registers shutdown', async () => {
    const supervisor = await startSocialOpenIMAgentReceivers({
      SOCIAL_OPENIM_AGENT_RECEIVERS_ENABLED: 'true',
      SOCIAL_OPENIM_AGENT_RECEIVER_IDS: 'agent-a,agent-b',
      LEAF_TENANT_ID: 'tenant-1',
    });

    expect(mockCreateSupervisor).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: 'tenant-1',
        agentIds: ['agent-a', 'agent-b'],
        getSession: expect.any(Function),
        processPointer: expect.any(Function),
        binaryPath: '/usr/local/bin/openim-agent-receiver',
      }),
    );
    expect(mockStart).toHaveBeenCalledTimes(1);
    expect(mockRegisterShutdownTask).toHaveBeenCalledWith(
      'Social OpenIM Agent receivers',
      expect.any(Function),
      { priority: 30 },
    );
    expect(supervisor.isReady()).toBe(true);
  });

  it('retries an unavailable Hub without holding API readiness and stops on shutdown', async () => {
    jest.useFakeTimers();
    try {
      mockStart.mockRejectedValueOnce(new Error('HUB_NOT_READY'));
      startSocialOpenIMAgentReceiversAfterReadiness({
        SOCIAL_OPENIM_AGENT_RECEIVERS_ENABLED: 'true',
        SOCIAL_OPENIM_AGENT_RECEIVER_IDS: 'agent-a,agent-b',
        LEAF_TENANT_ID: 'tenant-1',
      });
      expect(mockStart).toHaveBeenCalledTimes(1);
      for (let i = 0; i < 3; i++) await Promise.resolve();
      await jest.advanceTimersByTimeAsync(5000);
      expect(mockStart).toHaveBeenCalledTimes(2);
      expect(mockRegisterShutdownTask).toHaveBeenCalledTimes(1);
      await mockRegisterShutdownTask.mock.calls[0][1]();
      expect(mockStop).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(5000);
      expect(mockStart).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('uses the Social tenant when it differs from the LEAF tenant', async () => {
    await startSocialOpenIMAgentReceivers({
      SOCIAL_OPENIM_AGENT_RECEIVERS_ENABLED: 'true',
      SOCIAL_OPENIM_AGENT_RECEIVER_IDS: 'agent-a,agent-b',
      SOCIAL_TENANT_ID: 'social-tenant',
      LEAF_TENANT_ID: 'business-tenant',
    });
    expect(mockCreateSupervisor).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: 'social-tenant' }),
    );
  });

  it('fails closed when enabled without two distinct Agent IDs', async () => {
    await expect(
      startSocialOpenIMAgentReceivers({
        SOCIAL_OPENIM_AGENT_RECEIVERS_ENABLED: 'true',
        SOCIAL_OPENIM_AGENT_RECEIVER_IDS: 'agent-a,agent-a',
        LEAF_TENANT_ID: 'tenant-1',
      }),
    ).rejects.toThrow('SOCIAL_OPENIM_AGENT_RECEIVER_CONFIG_INVALID');
    expect(mockCreateSupervisor).not.toHaveBeenCalled();
  });
});

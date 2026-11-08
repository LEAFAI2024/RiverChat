const mockAdmit = jest.fn();
const mockClaim = jest.fn();
const mockRelease = jest.fn();
const mockInitialize = jest.fn();
const mockProject = jest.fn();

jest.mock('@librechat/api', () => ({
  ...jest.requireActual('@librechat/api'),
  allowLeafGeneration: () => true,
  getAgentStartupTelemetry: () => undefined,
  startAgentProjectContextResolution: (...args) => mockProject(...args),
  checkAndIncrementPendingRequest: async () => ({ allowed: true }),
  decrementPendingRequest: async () => undefined,
  GenerationJobManager: {
    claimGeneration: (...args) => mockClaim(...args),
    releaseGeneration: (...args) => mockRelease(...args),
    resumeClaimedGeneration: async () => undefined,
    ownsUnstartedGenerationClaim: async () => true,
  },
}));
jest.mock('~/server/services/leaf', () => ({
  captureConversation: async () => true,
  addConversationWorkContext: async () => true,
  admitPrivateEmailFirstTurn: (...args) => mockAdmit(...args),
}));
jest.mock('~/models', () => ({ getConvo: async () => null }));
jest.mock('~/cache', () => ({}));
jest.mock('~/server/cleanup', () => ({}));
jest.mock('~/server/services/Schedules', () => ({}));
jest.mock('~/server/services/Endpoints/agents/eventChildLease', () => ({}));
jest.mock('~/server/services/Agents/triggers', () => ({}));
jest.mock('~/server/services/MCPRequestContext', () => ({
  cleanupMCPRequestContextForReq: async () => undefined,
}));
jest.mock('~/server/services/Config', () => ({ getEndpointsConfig: async () => ({}) }));
jest.mock('~/server/services/MCP', () => ({ getAccessibleMCPServers: async () => ({}) }));
jest.mock('~/server/services/Endpoints/agents', () =>
  jest.requireActual('~/server/services/Endpoints/agents/build'),
);
jest.mock('~/server/services/Endpoints/assistants', () => ({}));
jest.mock('~/server/services/Endpoints/azureAssistants', () => ({}));

let controller;
beforeAll(() => {
  const previous = process.env.LEAF_LOGIN_ENABLED;
  process.env.LEAF_LOGIN_ENABLED = 'true';
  controller = require('../request');
  if (previous === undefined) delete process.env.LEAF_LOGIN_ENABLED;
  else process.env.LEAF_LOGIN_ENABLED = previous;
});

beforeEach(() => {
  jest.clearAllMocks();
  mockRelease.mockResolvedValue(undefined);
  mockProject.mockResolvedValue({ projectId: 'project-owner' });
  mockClaim.mockImplementation(async (_user, _request, streamId) => ({
    claimed: true,
    existing: {
      streamId,
      conversationId: streamId,
      claimToken: 'server-claim',
      claimedAt: Date.now(),
    },
  }));
  // Stop at the real controller's admission boundary; no provider or mail is invoked.
  mockAdmit.mockResolvedValue({ ok: false, code: 'EMAIL_ACCESS_DENIED' });
});

it('passes server-loaded native assistant and policy into admission, ignoring body identity', async () => {
  const assistant = expect.objectContaining({ provider: 'openAI', model: 'gpt-6-luna' });
  const policy = {
    enforce: true,
    prioritize: true,
    list: [
      {
        name: 'leaf-assistant',
        label: 'LEAF',
        preset: { endpoint: 'openAI', model: 'gpt-6-luna' },
      },
    ],
  };
  const req = {
    user: { id: 'user-owner', tenantId: 'tenant-owner', provider: 'leaf' },
    baseUrl: '/api/agents/chat',
    body: {
      text: 'Read my email',
      clientRequestId: 'email-first',
      privateEmailIntent: true,
      endpoint: 'openAI',
      model: 'stale-client-model',
      assistant: { id: 'body-forged' },
      spec: 'body-forged',
      endpointOption: {
        endpoint: 'openAI',
        spec: 'body-forged',
        agent: { id: 'body-forged', provider: 'openAI', model: 'gpt-6-luna' },
      },
    },
    config: { interfaceConfig: {}, modelSpecs: policy },
  };
  const res = {
    status: jest.fn().mockReturnThis(),
    set: jest.fn().mockReturnThis(),
    json: jest.fn(),
  };
  const middleware = require('../../../middleware/buildEndpointOption');
  const next = jest.fn();
  await middleware(req, res, next);
  expect(next).toHaveBeenCalledTimes(1);
  expect((await req.body.endpointOption.agent).id).not.toBe('body-forged');
  await controller(req, res, jest.fn(), mockInitialize, null);
  expect(mockAdmit).toHaveBeenCalledWith(
    req,
    expect.objectContaining({
      assistant,
      modelSpecs: policy,
      spec: 'leaf-assistant',
      endpoint: 'openAI',
      initialAgentId: null,
      claimToken: 'server-claim',
      projectId: 'project-owner',
    }),
  );
  expect(mockInitialize).not.toHaveBeenCalled();
  expect(req.privateEmailContentRead).not.toBe(true);
  expect(mockRelease).toHaveBeenCalled();
});

it('does not admit a normal openAI request without explicit private Email intent', async () => {
  const req = {
    user: { id: 'user-owner', tenantId: 'tenant-owner' },
    body: {
      text: 'Hello',
      clientRequestId: 'ordinary-first',
      endpointOption: { endpoint: 'openAI' },
    },
    config: {},
  };
  // Stop after the intent gate at job creation, before provider initialization.
  const res = {
    status: jest.fn().mockReturnThis(),
    set: jest.fn().mockReturnThis(),
    json: jest.fn(),
    on: jest.fn(),
  };
  await controller(req, res, jest.fn(), mockInitialize, null);
  expect(mockAdmit).not.toHaveBeenCalled();
  expect(req.privateEmailContentRead).not.toBe(true);
});

it('returns actionable 409 for the real no-project first-turn path and releases its generation claim', async () => {
  mockProject.mockImplementationOnce((input) =>
    jest.requireActual('@librechat/api').startAgentProjectContextResolution(input),
  );
  const req = {
    user: { id: 'user-owner', tenantId: 'tenant-owner' },
    body: {
      text: 'Search my email',
      clientRequestId: 'email-no-project',
      privateEmailIntent: true,
      endpointOption: { endpoint: 'openAI' },
    },
    config: { interfaceConfig: {} },
  };
  const res = {
    status: jest.fn().mockReturnThis(),
    set: jest.fn().mockReturnThis(),
    json: jest.fn(),
  };
  await controller(req, res, jest.fn(), mockInitialize, null);
  expect(res.status).toHaveBeenCalledWith(409);
  expect(res.json).toHaveBeenCalledWith(
    expect.objectContaining({ code: 'EMAIL_PROJECT_REQUIRED' }),
  );
  expect(mockAdmit).not.toHaveBeenCalled();
  expect(mockInitialize).not.toHaveBeenCalled();
  expect(mockRelease).toHaveBeenCalledTimes(1);
  expect(req.privateEmailContentRead).not.toBe(true);
});

it('keeps failed project resolution distinct from no project and does not initialize a shared turn', async () => {
  mockProject.mockRejectedValueOnce(new Error('synthetic database failure with sensitive data'));
  const req = {
    user: { id: 'user-owner', tenantId: 'tenant-owner' },
    body: {
      text: 'Search',
      clientRequestId: 'email-project-failure',
      privateEmailIntent: true,
      endpointOption: { endpoint: 'openAI' },
    },
    config: { interfaceConfig: {} },
  };
  const res = {
    status: jest.fn().mockReturnThis(),
    set: jest.fn().mockReturnThis(),
    json: jest.fn(),
  };
  await controller(req, res, jest.fn(), mockInitialize, null);
  expect(res.status).toHaveBeenCalledWith(503);
  expect(res.json).toHaveBeenCalledWith(
    expect.objectContaining({ code: 'EMAIL_PROJECT_CONTEXT_UNAVAILABLE' }),
  );
  expect(JSON.stringify(res.json.mock.calls)).not.toContain('sensitive data');
  expect(mockAdmit).not.toHaveBeenCalled();
  expect(mockInitialize).not.toHaveBeenCalled();
  expect(mockRelease).toHaveBeenCalledTimes(1);
});

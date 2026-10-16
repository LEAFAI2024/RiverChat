const mockProvider = jest.fn();
const mockBuilder = jest.fn((_req, endpoint, parsedBody) => {
  mockProvider();
  return { endpoint, ...parsedBody };
});
const mockFiles = jest.fn();
const mockConfig = jest.fn().mockResolvedValue({});

jest.mock('@librechat/api', () => ({
  ...jest.requireActual('@librechat/api'),
  handleError: jest.fn(),
}));
jest.mock('@librechat/data-schemas', () => ({
  logger: { error: jest.fn(), debug: jest.fn() },
}));
jest.mock('~/server/services/Endpoints/agents', () => ({ buildOptions: mockBuilder }));
jest.mock('~/server/services/Endpoints/assistants', () => ({ buildOptions: mockBuilder }));
jest.mock('~/server/services/Endpoints/azureAssistants', () => ({ buildOptions: mockBuilder }));
jest.mock('~/server/services/Config', () => ({ getEndpointsConfig: mockConfig }));
jest.mock('~/models', () => ({ updateFilesUsage: mockFiles }));

const middleware = require('../buildEndpointOption');
const policy = {
  enforce: true,
  prioritize: true,
  list: [
    {
      name: 'leaf-assistant',
      label: 'Managed',
      preset: { endpoint: 'openAI', model: 'gpt-6-luna' },
    },
  ],
};
const body = {
  spec: 'leaf-assistant',
  endpoint: 'openAI',
  model: 'gpt-4o',
  files: ['synthetic-file'],
};

function request(selection, modelSpecs = policy, provider = 'leaf') {
  return {
    user: { id: 'synthetic-owner', provider },
    config: { modelSpecs },
    baseUrl: '/api/agents/chat',
    body: selection,
  };
}
function response() {
  return { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
}

describe('actual middleware and source policy: LEAF denial precedes downstream side effects', () => {
  beforeEach(() => jest.clearAllMocks());

  test.each([
    [
      'endpoint override',
      { ...body, endpoint: 'anthropic' },
      policy,
      'LEAF_MODEL_SELECTION_DENIED',
    ],
    [
      'stored agent bypass',
      { ...body, agent_id: 'synthetic-agent' },
      policy,
      'LEAF_MODEL_SELECTION_DENIED',
    ],
    ['absent policy', body, null, 'LEAF_MODEL_POLICY_REQUIRED'],
    ['unenforced policy', body, { ...policy, enforce: false }, 'LEAF_MODEL_POLICY_REQUIRED'],
    [
      'ambiguous policy',
      body,
      { ...policy, list: [...policy.list, ...policy.list] },
      'LEAF_MODEL_POLICY_REQUIRED',
    ],
  ])(
    '%s returns 403 without config, builder, provider boundary, files or next',
    async (_name, input, config, code) => {
      const res = response();
      const next = jest.fn();
      const req = request(input, config);
      await middleware(req, res, next);
      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        code,
        error_code: code,
        write_allowed: false,
      });
      expect(mockConfig).not.toHaveBeenCalled();
      expect(mockBuilder).not.toHaveBeenCalled();
      expect(mockProvider).not.toHaveBeenCalled();
      expect(mockFiles).not.toHaveBeenCalled();
      expect(next).not.toHaveBeenCalled();
      expect(req.body.endpointOption).toBeUndefined();
    },
  );

  test.each(['leaf', 'local'])(
    '%s stale model is replaced by the enforced spec before reaching the builder',
    async (provider) => {
      const req = request({ ...body }, policy, provider);
      const res = response();
      const next = jest.fn();
      await middleware(req, res, next);
      expect(res.status).not.toHaveBeenCalled();
      expect(mockConfig).toHaveBeenCalledTimes(1);
      expect(mockBuilder).toHaveBeenCalledTimes(1);
      expect(mockProvider).toHaveBeenCalledTimes(1);
      expect(req.body.endpointOption.model).toBe('gpt-6-luna');
      expect(next).toHaveBeenCalledTimes(1);
    },
  );

  test('a legacy LEAF request without spec receives only the sole enforced server spec', async () => {
    const req = request({ ...body, spec: undefined });
    const res = response();
    const next = jest.fn();
    await middleware(req, res, next);
    expect(res.status).not.toHaveBeenCalled();
    expect(mockBuilder).toHaveBeenCalledTimes(1);
    expect(req.body.endpointOption.model).toBe('gpt-6-luna');
    expect(req.body.endpointOption.spec).toBe('leaf-assistant');
    expect(next).toHaveBeenCalledTimes(1);
  });

  test('a stale LEAF conversation spec is replaced by the sole enforced server spec', async () => {
    const req = request({ ...body, spec: 'retired-spec' });
    const res = response();
    const next = jest.fn();
    await middleware(req, res, next);
    expect(res.status).not.toHaveBeenCalled();
    expect(mockBuilder).toHaveBeenCalledTimes(1);
    expect(req.body.endpointOption.model).toBe('gpt-6-luna');
    expect(req.body.endpointOption.spec).toBe('leaf-assistant');
    expect(next).toHaveBeenCalledTimes(1);
  });
});

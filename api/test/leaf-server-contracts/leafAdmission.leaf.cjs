const { EventEmitter } = require('node:events');

const mockNext = (_req, _res, next) => next();
const mockTerminal = jest.fn((_req, res) =>
  res.status(200).json({ fixtureControllerReached: true }),
);
const mockGetJob = jest.fn(async () => null);
const mockAbortJob = jest.fn(async () => ({ success: true, jobData: {} }));
const mockCancel = jest.fn(async () => true);
const mockNoteSteersRemoved = jest.fn(async () => undefined);
const mockManager = {
  getJob: mockGetJob,
  abortJob: mockAbortJob,
  steering: { cancel: mockCancel },
  noteSteersRemoved: mockNoteSteersRemoved,
};
const mockStartupTelemetry = jest.fn();
const mockLeafScope = jest.fn((_req, res) =>
  res.status(401).json({ error_code: 'SESSION_INVALID', write_allowed: false }),
);

jest.mock('@librechat/api', () => ({
  ...jest.requireActual('../../../packages/api/src/leaf/login/guards'),
  GenerationJobManager: mockManager,
  handleSteerCancel: jest.requireActual('../../../packages/api/src/agents/steering/request')
    .handleSteerCancel,
  isEnabled: () => false,
  isHITLEnabled: () => false,
  isAgentTriggerRequest: () => false,
  isScheduleFireRequest: () => false,
  captureScheduleFireContext: jest.fn(),
  createMessageFilterPii: () => mockNext,
  getAgentStartupTelemetry: mockStartupTelemetry,
}));
jest.mock('~/stream/GenerationJobManager', () => ({ GenerationJobManager: mockManager }));
// Cancel never invokes model steering capabilities; keep the external SDK out of this fixture.
jest.mock('../../../packages/api/src/agents/steering/runtime', () => ({
  isSteeringSupported: jest.fn(),
}));
jest.mock('~/server/services/PermissionService', () => ({}));
jest.mock('~/server/middleware/roles/capabilities', () => ({}));
jest.mock('@librechat/api/telemetry', () => ({ createSseStreamTelemetry: jest.fn() }));
jest.mock('@librechat/data-schemas', () => ({
  logger: { debug: jest.fn(), warn: jest.fn(), error: jest.fn(), info: jest.fn() },
}));
jest.mock('~/server/middleware', () => ({
  setHeaders: mockNext,
  validateModel: mockNext,
  buildEndpointOption: mockNext,
  handleAbort: () => mockTerminal,
  configMiddleware: mockNext,
  requireJwtAuth: mockNext,
  checkBan: mockNext,
  uaParser: mockNext,
  moderateText: mockNext,
  messageIpLimiter: mockNext,
  messageUserLimiter: mockNext,
}));
jest.mock('~/server/middleware/validate/convoAccess', () => mockNext);
jest.mock('~/server/middleware/validate/subagentThreadTurn', () => mockNext);
jest.mock('~/server/middleware/assistants/validate', () => mockNext);
jest.mock('~/server/controllers/assistants/chatV1', () => mockTerminal);
jest.mock('~/server/controllers/assistants/chatV2', () => mockTerminal);
jest.mock('~/server/routes/agents/middleware', () => ({
  checkAgentPermission: mockNext,
  preAuthTenantMiddleware: mockNext,
  requireRemoteAgentAuth: mockNext,
  checkRemoteAgentsFeature: mockNext,
}));
jest.mock('~/server/controllers/agents/openai', () => ({
  OpenAIChatCompletionController: mockTerminal,
  ListModelsController: mockTerminal,
  GetModelController: mockTerminal,
}));
jest.mock('~/server/controllers/agents/responses', () => ({
  createResponse: mockTerminal,
  getResponse: mockTerminal,
  listModels: mockTerminal,
}));
jest.mock('~/server/controllers/agents/steer', () => {
  const controller = (...args) => mockTerminal(...args);
  controller.SteerDeliveryController = mockTerminal;
  controller.SteerCancelController = jest.requireActual(
    '~/server/controllers/agents/steer',
  ).SteerCancelController;
  controller.SteerArmController = mockTerminal;
  return controller;
});
jest.mock('~/server/routes/agents/chat', () => {
  const router = require('express').Router();
  router.use(mockTerminal);
  return router;
});
jest.mock('~/server/routes/agents/v1', () => ({ v1: require('express').Router() }));
jest.mock('~/server/services/leaf', () => ({
  existingConversation: mockLeafScope,
  captureConversation: jest.fn(async () => {
    throw new Error('EXTERNAL_CAPTURE_FORBIDDEN');
  }),
}));
jest.mock('~/models', () => ({ saveMessage: jest.fn() }));
jest.mock('~/server/services/Schedules', () => ({}));
jest.mock('~/server/services/MCPRequestContext', () => ({}));
jest.mock('~/server/cleanup', () => ({}));
jest.mock('~/cache', () => ({}));

const originalFlag = process.env.LEAF_LOGIN_ENABLED;
function load(modulePath, flag) {
  if (flag === undefined) delete process.env.LEAF_LOGIN_ENABLED;
  else process.env.LEAF_LOGIN_ENABLED = flag;
  let loaded;
  jest.isolateModules(() => {
    loaded = require(modulePath);
  });
  return loaded;
}
function request(provider, url, method = 'POST') {
  return Object.assign(new EventEmitter(), {
    method,
    url,
    originalUrl: url,
    baseUrl: '',
    params: {},
    query: {},
    headers: { 'x-librechat-generation-protocol': '2' },
    get: () => '2',
    user: { id: 'synthetic-retained-user', provider },
    body: {
      provider: provider === 'leaf' ? 'local' : 'leaf',
      clientRequestId: 'invalid request id!',
    },
  });
}
function dispatch(router, req) {
  return new Promise((resolve, reject) => {
    const res = {
      locals: {},
      statusCode: 200,
      status(code) {
        this.statusCode = code;
        return this;
      },
      set: jest.fn(),
      setHeader: jest.fn(),
      json(body) {
        resolve({ status: this.statusCode, body });
        return this;
      },
    };
    router.handle(req, res, (error) => {
      if (error) reject(error);
      else resolve({ status: 404, body: { fixtureNoRoute: true } });
    });
  });
}

afterEach(() => {
  if (originalFlag === undefined) delete process.env.LEAF_LOGIN_ENABLED;
  else process.env.LEAF_LOGIN_ENABLED = originalFlag;
});
beforeEach(() => {
  mockGetJob.mockResolvedValue(null);
});

describe.each(['false', undefined, 'true'])('actual owner cleanup, flag %s', (flag) => {
  describe.each(['/chat/abort', '/chat/steer/cancel'])('%s', (url) => {
    test.each(['leaf', 'local'])(
      '%s owner reaches cleanup without scope continuation',
      async (provider) => {
        const router = load('~/server/routes/agents/index', flag);
        const req = request(provider, url);
        req.originalUrl = `/api/agents${url}`;
        req.user.tenantId = 'tenant-a';
        req.body = {
          conversationId: 'owned-conversation',
          steerId: 'queued-steer',
          generationCreatedAt: 123,
        };
        mockGetJob.mockResolvedValue({
          createdAt: 123,
          status: 'running',
          metadata: { userId: req.user.id, tenantId: 'tenant-a', generationProtocolVersion: 2 },
        });
        const result = await dispatch(router, req);
        expect(result.status).toBe(200);
        expect(result.body).toMatchObject(
          url === '/chat/abort'
            ? { success: true, aborted: 'owned-conversation' }
            : { removed: true },
        );
        expect(mockLeafScope).not.toHaveBeenCalled();
        const aborting = url === '/chat/abort';
        expect(mockAbortJob).toHaveBeenCalledTimes(aborting ? 1 : 0);
        expect(mockAbortJob.mock.calls[0]?.[0]).toBe(aborting ? 'owned-conversation' : undefined);
        expect(mockAbortJob.mock.calls[0]?.[1]?.expectedCreatedAt).toBe(aborting ? 123 : undefined);
        expect(mockCancel).toHaveBeenCalledTimes(aborting ? 0 : 1);
        expect(mockCancel.mock.calls[0]).toEqual(
          aborting ? undefined : ['owned-conversation', 'queued-steer', 123],
        );
      },
    );
    test.each(['different-owner', 'different-tenant'])(
      'rejects %s before mutation',
      async (mismatch) => {
        const router = load('~/server/routes/agents/index', flag);
        const req = request('leaf', url);
        req.originalUrl = `/api/agents${url}`;
        req.user.tenantId = 'tenant-a';
        req.body = {
          conversationId: 'owned-conversation',
          steerId: 'queued-steer',
          generationCreatedAt: 123,
        };
        mockGetJob.mockResolvedValue({
          createdAt: 123,
          status: 'running',
          metadata: {
            userId: mismatch === 'different-owner' ? 'other-owner' : req.user.id,
            tenantId: mismatch === 'different-tenant' ? 'tenant-b' : 'tenant-a',
            generationProtocolVersion: 2,
          },
        });
        const result = await dispatch(router, req);
        expect(result.status).toBe(403);
        expect(result.body).toMatchObject(
          url === '/chat/abort' ? { error: 'Unauthorized' } : { code: 'UNAUTHORIZED' },
        );
        expect(mockGetJob).toHaveBeenCalled();
        expect(mockAbortJob).not.toHaveBeenCalled();
        expect(mockCancel).not.toHaveBeenCalled();
      },
    );
  });
});

describe('actual generation route assembly with declared auth/terminal fixtures, no server sockets', () => {
  describe.each(['false', undefined])('exact cleanup router exception, flag %s', (flag) => {
    test.each([
      ['GET', '/chat/abort', '/api/agents/chat/abort'],
      ['POST', '/chat/abort/extra', '/api/agents/chat/abort/extra'],
      ['POST', '/chat/abort', '/other/api/agents/chat/abort'],
      ['POST', '/chat/agents', '/api/agents/chat/agents?next=/api/agents/chat/abort'],
    ])('rejects %s %s with original URL %s', async (method, url, originalUrl) => {
      const router = load('~/server/routes/agents/index', flag);
      const req = request('leaf', url, method);
      req.originalUrl = originalUrl;
      expect(await dispatch(router, req)).toMatchObject({
        status: 403,
        body: { error_code: 'LEAF_LOGIN_DISABLED' },
      });
      expect(mockGetJob).not.toHaveBeenCalled();
      expect(mockAbortJob).not.toHaveBeenCalled();
      expect(mockCancel).not.toHaveBeenCalled();
    });
  });
  describe.each([
    ['~/server/routes/assistants/chatV1', '/'],
    ['~/server/routes/assistants/chatV2', '/'],
    ['~/server/routes/agents/openai', '/chat/completions'],
    ['~/server/routes/agents/responses', '/'],
  ])('%s', (modulePath, url) => {
    test.each(['false', undefined, 'true'])(
      'flag %s rejects Leaf before terminal execution',
      async (flag) => {
        const router = load(modulePath, flag);
        const result = await dispatch(router, request('leaf', url));
        expect(result.status).toBe(403);
        expect(result.body).toEqual(
          expect.objectContaining({
            error_code: 'LEAF_GENERATION_UNSUPPORTED',
            write_allowed: false,
          }),
        );
        expect(mockTerminal).not.toHaveBeenCalled();
      },
    );
    test.each(['false', undefined, 'true'])(
      'flag %s preserves non-Leaf, ignoring body provider',
      async (flag) => {
        const router = load(modulePath, flag);
        expect(await dispatch(router, request('local', url))).toEqual({
          status: 200,
          body: { fixtureControllerReached: true },
        });
        expect(mockTerminal).toHaveBeenCalledTimes(1);
      },
    );
  });
  describe.each([
    ['GET', '/chat/stream/synthetic-stream'],
    ['POST', '/chat/agents'],
    ['POST', '/chat/resume'],
    ['POST', '/chat/steer'],
    ['POST', '/chat/steer/arm'],
    ['POST', '/chat/steer/deliver'],
  ])('native agent %s %s', (method, url) => {
    test.each(['false', undefined])(
      'flag %s rejects Leaf before stream reads/controllers',
      async (flag) => {
        const router = load('~/server/routes/agents/index', flag);
        const result = await dispatch(router, request('leaf', url, method));
        expect(result.status).toBe(403);
        expect(result.body).toEqual(
          expect.objectContaining({ error_code: 'LEAF_LOGIN_DISABLED', write_allowed: false }),
        );
        expect(mockGetJob).not.toHaveBeenCalled();
        expect(mockTerminal).not.toHaveBeenCalled();
        expect(mockLeafScope).not.toHaveBeenCalled();
      },
    );
    test.each(['false', undefined])('flag %s preserves native non-Leaf control', async (flag) => {
      const router = load('~/server/routes/agents/index', flag);
      const result = await dispatch(router, request('local', url, method));
      expect(result.status).toBe(method === 'GET' ? 404 : 200);
      expect(result.body.error_code).toBeUndefined();
    });
  });
  test('enabled Leaf stream still invokes existing scope enforcement before any job read', async () => {
    const router = load('~/server/routes/agents/index', 'true');
    expect(await dispatch(router, request('leaf', '/chat/stream/synthetic-stream', 'GET'))).toEqual(
      {
        status: 401,
        body: { error_code: 'SESSION_INVALID', write_allowed: false },
      },
    );
    expect(mockLeafScope).toHaveBeenCalledTimes(1);
    expect(mockGetJob).not.toHaveBeenCalled();
  });
});

describe.each(['request', 'resume'])('actual direct %s controller admission', (controller) => {
  test.each(['false', undefined])(
    'flag %s rejects Leaf before telemetry/job/provider work',
    async (flag) => {
      const handler = load(`~/server/controllers/agents/${controller}`, flag);
      const req = request('leaf', '/');
      const res = {
        set: jest.fn(),
        setHeader: jest.fn(),
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
      };
      await handler(req, res, jest.fn(), jest.fn(), jest.fn());
      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          error_code: 'LEAF_LOGIN_DISABLED',
          generationProtocolVersion: 2,
          write_allowed: false,
        }),
      );
      expect(mockGetJob).not.toHaveBeenCalled();
      expect(mockStartupTelemetry).not.toHaveBeenCalled();
    },
  );
  test.each(['false', undefined])(
    'flag %s preserves non-Leaf validation rather than disabled denial',
    async (flag) => {
      const handler = load(`~/server/controllers/agents/${controller}`, flag);
      const req = request('local', '/');
      const res = {
        set: jest.fn(),
        setHeader: jest.fn(),
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
      };
      await handler(req, res, jest.fn(), jest.fn(), jest.fn());
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).not.toHaveBeenCalledWith(
        expect.objectContaining({ error_code: 'LEAF_LOGIN_DISABLED' }),
      );
      expect(mockGetJob).not.toHaveBeenCalled();
    },
  );
});

const express = require('express');
const request = require('supertest');
const MOCKS = '../../server/routes/__test-utils__/convos-route-mocks';
const localHistory = require('../../server/routes/__test-utils__/leaf-history-local').history;

jest.mock('@librechat/agents', () => require(MOCKS).agents());
jest.mock('@librechat/api', () => require(MOCKS).api());
jest.mock('@librechat/data-schemas', () => require(MOCKS).dataSchemas());
jest.mock('librechat-data-provider', () => require(MOCKS).dataProvider());
jest.mock('~/models', () => ({
  ...require(MOCKS).sharedModels(),
  getMessages: jest.fn(),
  getMessagesByCursor: jest.fn(),
  searchMessages: jest.fn(),
  getConvosQueried: jest.fn(),
}));
jest.mock('~/server/middleware/requireJwtAuth', () => require(MOCKS).requireJwtAuth());
jest.mock('~/server/services/GraphApiService', () => ({
  entraIdPrincipalFeatureEnabled: jest.fn(() => false),
  getEntraGroupDetailsBatch: jest.fn(),
  getGroupMembers: jest.fn(),
  getGroupOwners: jest.fn(),
  getUserEntraGroups: jest.fn(),
  getUserOwnedEntraGroups: jest.fn(),
}));
jest.mock('~/server/middleware', () => ({
  ...require(MOCKS).middlewarePassthrough(),
  requireJwtAuth: (req, _res, next) => next(),
  validateMessageReq: (req, _res, next) => next(),
  prepareMessageRequestValidation: (req, _res, next) => {
    req.messageRequestValidation = {
      shouldFetchMessages: req.params.conversationId !== 'new',
      promise: Promise.resolve({ ok: true }),
    };
    next();
  },
}));
jest.mock('~/server/utils/import/fork', () => require(MOCKS).forkUtils());
jest.mock('~/server/utils/import', () => require(MOCKS).importUtils());
jest.mock('~/cache/getLogStores', () => require(MOCKS).logStores());
jest.mock('~/server/routes/files/multer', () => require(MOCKS).multerSetup());
jest.mock('multer', () => require(MOCKS).multerLib());
jest.mock('~/server/services/Endpoints/azureAssistants', () => require(MOCKS).assistantEndpoint());
jest.mock('~/server/services/Endpoints/assistants', () => require(MOCKS).assistantEndpoint());
jest.mock('~/server/services/Endpoints/agents/subagentThreadStore', () =>
  require(MOCKS).subagentThreadStore(),
);
jest.mock('~/server/services/Artifacts/update', () => ({}));

const mockContext = jest.fn();
const mockReadableIds = jest.fn();
jest.mock('~/server/services/leaf', () => {
  const { createLeafHistory } = jest.requireActual('../../../packages/api/src/leaf/login/history');
  return {
    history: createLeafHistory({
      ready: Promise.resolve(),
      bridge: { context: (...args) => mockContext(...args) },
      conversations: { readableIds: (...args) => mockReadableIds(...args) },
      getNativeUserId: (req) => req.user.id,
      isLeafUser: (req) => req.user.provider === 'leaf',
      reportFailure: jest.fn(),
    }),
  };
});

describe('actual native history routes with the LEAF read boundary', () => {
  const db = require('~/models');
  const { FoundationError } = require('../../../packages/api/src/leaf/foundation/types');
  let app;
  beforeAll(() => {
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.user = { id: 'native-a', provider: req.get('principal') === 'local' ? 'local' : 'leaf' };
      req.cookies = { leaf_bridge: 'synthetic-bridge' };
      next();
    });
    app.use('/api/convos', require('../../server/routes/convos'));
    app.use('/api/messages', require('../../server/routes/messages'));
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockContext.mockImplementation(async () => ({
      tenantId: 'synthetic-tenant',
      riverUserId: 'native-a',
      leafUserId: '51',
      sessionId: 'synthetic-bridge',
    }));
    mockReadableIds.mockImplementation(async () => ['bound']);
    db.getConvosByCursor.mockResolvedValue({ conversations: [], nextCursor: null });
    db.getMessagesByCursor.mockResolvedValue({ messages: [], nextCursor: null });
    db.getMessages.mockResolvedValue([]);
    db.getConvo.mockResolvedValue({ conversationId: 'bound', user: 'native-a' });
  });

  it('passes the server-owned allow set to native conversation pagination', async () => {
    expect((await request(app).get('/api/convos')).status).toBe(200);
    expect(db.getConvosByCursor).toHaveBeenCalledWith(
      'native-a',
      expect.objectContaining({ allowedConversationIds: ['bound'] }),
    );
  });

  test.each([
    '/api/convos/unbound',
    '/api/messages/unbound',
    '/api/messages/unbound/msg',
    '/api/messages?conversationId=unbound',
    '/api/messages?conversationId=unbound&messageId=msg',
  ])('rejects unbound direct history through %s without reading its content', async (url) => {
    expect((await request(app).get(url)).status).toBe(403);
    expect(db.getConvo).not.toHaveBeenCalled();
    expect(db.getMessages).not.toHaveBeenCalled();
    expect(db.getMessagesByCursor).not.toHaveBeenCalled();
  });

  test.each([
    '/api/convos/bound',
    '/api/messages/bound',
    '/api/messages/bound/msg',
    '/api/messages?conversationId=bound',
    '/api/messages?conversationId=bound&messageId=msg',
  ])(
    'reads permitted native-owner history through %s and rechecks before publication',
    async (url) => {
      expect((await request(app).get(url)).status).toBe(200);
      expect(mockContext).toHaveBeenCalledTimes(2);
    },
  );

  it('returns the native empty new-chat placeholder without treating it as a durable binding', async () => {
    const response = await request(app).get('/api/messages/new');
    expect(response.status).toBe(200);
    expect(response.body).toEqual([]);
    expect(db.getMessages).not.toHaveBeenCalled();
  });

  it('constrains search paging and actual message hydration to the permitted conversation set', async () => {
    db.searchMessages.mockResolvedValue({
      hits: [{ messageId: 'm', conversationId: 'bound', text: 'Synthetic indexed content' }],
    });
    db.getConvosQueried.mockResolvedValue({
      convoMap: { bound: { title: 'Synthetic title' } },
      nextCursor: null,
    });
    db.getMessages.mockResolvedValue([{ messageId: 'm', conversationId: 'bound' }]);
    const response = await request(app).get('/api/messages?search=test&pageSize=10');
    expect(response.status).toBe(200);
    expect(db.getConvosQueried).toHaveBeenCalledWith('native-a', expect.any(Array), null, 10, [
      'bound',
    ]);
    expect(db.getMessages).toHaveBeenCalledWith(
      expect.objectContaining({ user: 'native-a', conversationId: { $in: ['bound'] } }),
    );
    expect(response.body.messages).toHaveLength(1);
  });

  it('does not release stale search content without its matching owned native message', async () => {
    db.searchMessages.mockResolvedValue({
      hits: [{ messageId: 'm', conversationId: 'bound', text: 'Must not publish' }],
    });
    db.getConvosQueried.mockResolvedValue({
      convoMap: { bound: { title: 'Synthetic title' } },
      nextCursor: null,
    });
    db.getMessages.mockResolvedValue([{ messageId: 'm', conversationId: 'revoked' }]);
    const response = await request(app).get('/api/messages?search=test');
    expect(response.status).toBe(200);
    expect(response.body.messages).toEqual([]);
  });

  it('returns the authorized search cursor so a second page is reachable', async () => {
    mockReadableIds.mockResolvedValue(['bound', 'bound-two']);
    db.searchMessages.mockResolvedValue({
      hits: [
        { messageId: 'm-one', conversationId: 'bound' },
        { messageId: 'm-two', conversationId: 'bound-two' },
      ],
    });
    db.getConvosQueried.mockImplementation(async (_user, _hits, cursor) =>
      cursor === 'synthetic-next-page'
        ? { convoMap: { 'bound-two': { title: 'Synthetic second page' } }, nextCursor: null }
        : {
            convoMap: { bound: { title: 'Synthetic first page' } },
            nextCursor: 'synthetic-next-page',
          },
    );
    db.getMessages.mockImplementation(async (filter) =>
      filter.conversationId.$in.includes('bound')
        ? [{ messageId: 'm-one', conversationId: 'bound' }]
        : [{ messageId: 'm-two', conversationId: 'bound-two' }],
    );
    const first = await request(app).get('/api/messages?search=test&pageSize=1');
    expect(first.body.messages.map((message) => message.messageId)).toEqual(['m-one']);
    expect(first.body.nextCursor).toBe('synthetic-next-page');
    const second = await request(app).get(
      '/api/messages?search=test&pageSize=1&cursor=synthetic-next-page',
    );
    expect(second.body.messages.map((message) => message.messageId)).toEqual(['m-two']);
    expect(second.body.nextCursor).toBeNull();
  });

  it('does not publish a native conversation response after late bridge revocation', async () => {
    db.getConvo.mockImplementationOnce(async () => {
      mockContext.mockRejectedValue(new FoundationError('SESSION_INVALID'));
      return { title: 'Must not publish' };
    });
    const response = await request(app).get('/api/convos/bound');
    expect(response.status).toBe(401);
    expect(response.body.title).toBeUndefined();
  });

  it('preserves non-LEAF native history without bridge calls or Group query restrictions', async () => {
    expect((await request(app).get('/api/convos').set('principal', 'local')).status).toBe(200);
    expect(mockContext).not.toHaveBeenCalled();
    expect(db.getConvosByCursor).toHaveBeenCalledWith(
      'native-a',
      expect.objectContaining({ allowedConversationIds: undefined }),
    );
  });
});

describe('non-LEAF local history fixture', () => {
  test('continues to permit a local principal without a durable allow-list', async () => {
    const req = { user: { provider: 'local' } };
    const next = jest.fn();

    localHistory.prepare(req, {}, next);
    expect(localHistory.ids(req)).toBeUndefined();
    expect(localHistory.permits(req)).toBe(true);
    await expect(localHistory.verify(req)).resolves.toBe(true);
    expect(next).toHaveBeenCalledTimes(1);
  });

  test('rejects a LEAF principal for every history policy operation', async () => {
    const req = { user: { provider: 'leaf' } };
    const next = jest.fn();

    expect(() => localHistory.prepare(req, {}, next)).toThrow(
      'This non-LEAF regression fixture cannot authorize a LEAF principal',
    );
    expect(() => localHistory.ids(req)).toThrow(
      'This non-LEAF regression fixture cannot authorize a LEAF principal',
    );
    expect(() => localHistory.permits(req)).toThrow(
      'This non-LEAF regression fixture cannot authorize a LEAF principal',
    );
    await expect(localHistory.verify(req)).rejects.toThrow(
      'This non-LEAF regression fixture cannot authorize a LEAF principal',
    );
    expect(next).not.toHaveBeenCalled();
  });
});

const express = require('express');
const request = require('supertest');

const mockIsSubagentThreadWriteBlocked = jest.fn();
const mockLeafHistoryPermits = jest.fn(() => true);
const mockLeafHistoryVerify = jest.fn(async () => true);
const mockLeafExistingConversation = jest.fn((_req, _res, next) => next());
const mockLeafBoundConversationIds = [];
const mockToolCallPartRead = jest.fn((_req, res) =>
  res.status(200).json({ tool_call: { output: 'private tool output' } }),
);

jest.mock('@librechat/agents', () => ({ sleep: jest.fn() }));
jest.mock('~/server/services/leaf', () => ({
  history: {
    prepare: (_req, _res, next) => next(),
    ids: () => undefined,
    permits: (...args) => mockLeafHistoryPermits(...args),
    verify: (...args) => mockLeafHistoryVerify(...args),
  },
  existingConversation: (...args) => mockLeafExistingConversation(...args),
}));

jest.mock('@librechat/api', () => ({
  prepareToolCallPreviews: jest.fn(() => (messages) => Promise.resolve(messages)),
  createToolCallPartHandler: jest.fn(
    () =>
      (...args) =>
        mockToolCallPartRead(...args),
  ),
  rejectToolCallPreviewWrites: (_req, _res, next) => next(),
  withMessageToolCallPreviews: (_req, message) => message,
  withoutTraceRefs: jest.fn((message) => message),
  createPrivateTextView: jest.fn(() => (_req, _res, next) => next()),
  stripPrivateMessageFields: jest.fn((message) => message),
  createContentFilter: jest.fn(() => (_req, _res, next) => next()),
  unescapeLaTeX: jest.fn((value) => value),
  countTokens: jest.fn().mockResolvedValue(1),
  sendFeedbackScore: jest.fn().mockResolvedValue(undefined),
  traceIdForMessage: jest.fn((messageId) => `trace-${messageId}`),
  mergeQuotedTextForCount: jest.fn((text) => text),
  assertStoredMessageMutationAllowed: jest.fn(),
  assertChatMutationAllowed: jest.fn(),
  assertStoredMessageBranchAllowed: jest.fn(),
  mergeUserSubmittedPaths: (...lists) => [...new Set(lists.flat().filter(Boolean))],
  mergeUserSubmittedMessageFieldPaths: (...lists) => lists.flat().filter(Boolean),
  isContentFilterError: jest.fn(() => false),
  CHILD_THREAD_READ_ONLY_ERROR: 'This subagent thread is view-only.',
  isSubagentThreadWriteBlocked: (...args) => mockIsSubagentThreadWriteBlocked(...args),
  requireFeedbackEnabled: (req, res, next) => next(),
}));

jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
}));

jest.mock('~/models', () => ({
  getConvo: jest.fn(),
  getMessage: jest.fn(),
  getMessages: jest.fn(),
  saveConvo: jest.fn(),
  saveMessage: jest.fn(),
  updateMessage: jest.fn(),
  deleteMessages: jest.fn(),
  getConvosQueried: jest.fn(),
  searchMessages: jest.fn(),
  getMessagesByCursor: jest.fn(),
}));

jest.mock('~/server/services/Config', () => ({ getAppConfig: jest.fn() }));

jest.mock('~/server/services/Endpoints/agents/subagentThreadStore', () => ({
  isThreadActiveForOwner: jest.fn(),
}));

jest.mock('~/server/services/Artifacts/update', () => ({
  findAllArtifacts: jest.fn(),
  replaceArtifactContent: jest.fn(),
}));

jest.mock('~/server/middleware', () => ({
  requireJwtAuth: (req, _res, next) => next(),
  validateMessageReq: (req, _res, next) => next(),
  configMiddleware: (req, _res, next) => next(),
  sendValidationResponse: jest.fn(),
  prepareMessageRequestValidation: jest.fn(),
}));

describe('message mutation policy for durable subagent threads', () => {
  let app;
  const db = require('~/models');

  beforeAll(() => {
    const messagesRouter = require('../messages');
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.user = {
        id: 'owner-user',
        tenantId: 'tenant-a',
        ...(req.get('x-test-leaf') === '1' && { provider: 'leaf' }),
      };
      next();
    });
    app.use('/api/messages', messagesRouter);
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockLeafHistoryPermits.mockReturnValue(true);
    mockLeafHistoryVerify.mockResolvedValue(true);
    mockLeafBoundConversationIds.length = 0;
    mockLeafExistingConversation.mockImplementation((req, _res, next) => {
      mockLeafBoundConversationIds.push(req.params.streamId);
      next();
    });
    mockToolCallPartRead.mockImplementation((_req, res) =>
      res.status(200).json({ tool_call: { output: 'private tool output' } }),
    );
    mockIsSubagentThreadWriteBlocked.mockResolvedValue(true);
    db.getMessage.mockResolvedValue({
      messageId: 'message-1',
      conversationId: 'child-conversation',
      isCreatedByUser: false,
      content: [],
    });
    db.getMessages.mockResolvedValue([
      {
        messageId: 'message-1',
        conversationId: 'child-conversation',
        isCreatedByUser: false,
        content: [],
      },
    ]);
  });

  it('blocks every transcript-affecting message route through one shared policy', async () => {
    const responses = await Promise.all([
      request(app)
        .post('/api/messages/child-conversation')
        .send({ messageId: 'new-message', text: 'write' }),
      request(app)
        .put('/api/messages/child-conversation/message-1')
        .send({ text: 'edit', model: 'gpt-5' }),
      request(app).delete('/api/messages/child-conversation/message-1'),
      request(app).post('/api/messages/branch').send({
        messageId: 'message-1',
        agentId: 'agent-1',
      }),
      request(app).post('/api/messages/artifact/message-1').send({
        index: 0,
        original: 'before',
        updated: 'after',
      }),
    ]);

    expect(responses.map((response) => response.status)).toEqual([409, 409, 409, 409, 409]);
    for (const response of responses) {
      expect(response.body).toEqual({ error: 'This subagent thread is view-only.' });
    }
    expect(mockIsSubagentThreadWriteBlocked).toHaveBeenCalledTimes(5);
    expect(mockIsSubagentThreadWriteBlocked).toHaveBeenCalledWith(
      expect.objectContaining({ getConvo: expect.any(Function) }),
      {
        userId: 'owner-user',
        conversationId: 'child-conversation',
        tenantId: 'tenant-a',
      },
    );
    expect(db.saveMessage).not.toHaveBeenCalled();
    expect(db.saveConvo).not.toHaveBeenCalled();
    expect(db.updateMessage).not.toHaveBeenCalled();
    expect(db.deleteMessages).not.toHaveBeenCalled();
  });

  it('authorizes edits against the message owner conversation, not a writable URL', async () => {
    mockIsSubagentThreadWriteBlocked.mockResolvedValue(true);
    db.getMessages.mockResolvedValue([
      {
        messageId: 'message-1',
        conversationId: 'child-conversation',
        isCreatedByUser: true,
        content: [],
      },
    ]);

    const response = await request(app)
      .put('/api/messages/ordinary-conversation/message-1')
      .send({ text: 'forged edit', model: 'gpt-5' });

    expect(response.status).toBe(404);
    expect(mockIsSubagentThreadWriteBlocked).not.toHaveBeenCalled();
    expect(db.updateMessage).not.toHaveBeenCalled();
  });

  it('checks and re-verifies LEAF history scope before reading tool output', async () => {
    const scopeEvents = [];
    mockLeafHistoryPermits.mockImplementation((_req, _res, conversationId) => {
      scopeEvents.push(['permits', conversationId]);
      return true;
    });
    mockLeafHistoryVerify.mockImplementation(async () => {
      scopeEvents.push(['verify']);
      return true;
    });
    mockToolCallPartRead.mockImplementation((_req, res) => {
      scopeEvents.push(['read']);
      return res.status(200).json({ tool_call: { output: 'private tool output' } });
    });

    const response = await request(app)
      .get('/api/messages/conversation-1/message-1/parts/0?toolCallId=call-1')
      .set('x-test-leaf', '1');
    expect(response.status).toBe(200);
    expect(scopeEvents).toEqual([['permits', 'conversation-1'], ['verify'], ['read']]);
  });

  it('allows a message write only after its Group binding is verified', async () => {
    mockIsSubagentThreadWriteBlocked.mockResolvedValue(false);
    db.saveMessage.mockResolvedValue({
      messageId: 'new-message',
      conversationId: 'conversation-1',
      text: 'saved message',
      user: 'owner-user',
    });
    db.saveConvo.mockResolvedValue({ conversationId: 'conversation-1' });

    const response = await request(app)
      .post('/api/messages/conversation-1')
      .set('x-test-leaf', '1')
      .send({ messageId: 'new-message', text: 'saved message' });

    expect(response.status).toBe(201);
    expect(mockLeafBoundConversationIds).toEqual(['conversation-1']);
    expect(db.saveMessage).toHaveBeenCalledTimes(1);
  });

  it('does not write a message when its Group binding is denied', async () => {
    mockLeafExistingConversation.mockImplementation((req, res) => {
      mockLeafBoundConversationIds.push(req.params.streamId);
      return res.status(403).json({ error_code: 'CONVERSATION_SCOPE_NOT_USABLE' });
    });

    const response = await request(app)
      .post('/api/messages/conversation-outside-scope')
      .set('x-test-leaf', '1')
      .send({ messageId: 'new-message', text: 'must not be saved' });

    expect(response.status).toBe(403);
    expect(mockLeafBoundConversationIds).toEqual(['conversation-outside-scope']);
    expect(db.saveMessage).not.toHaveBeenCalled();
    expect(mockIsSubagentThreadWriteBlocked).not.toHaveBeenCalled();
  });

  it.each([
    ['edit', () => request(app).put('/api/messages/conversation-outside-scope/message-1')],
    ['delete', () => request(app).delete('/api/messages/conversation-outside-scope/message-1')],
    [
      'feedback update',
      () => request(app).put('/api/messages/conversation-outside-scope/message-1/feedback'),
    ],
    [
      'private text read',
      () => request(app).post('/api/messages/conversation-outside-scope/owner-text'),
    ],
  ])('blocks a LEAF %s unless the Group binding is verified', async (_operation, makeRequest) => {
    mockLeafExistingConversation.mockImplementation((req, res) => {
      mockLeafBoundConversationIds.push(req.params.streamId);
      return res.status(403).json({ error_code: 'CONVERSATION_SCOPE_NOT_USABLE' });
    });

    const response = await makeRequest().set('x-test-leaf', '1').send({ text: 'blocked' });

    expect(response.status).toBe(403);
    expect(mockLeafBoundConversationIds).toEqual(['conversation-outside-scope']);
    expect(db.updateMessage).not.toHaveBeenCalled();
    expect(db.deleteMessages).not.toHaveBeenCalled();
    expect(db.saveMessage).not.toHaveBeenCalled();
  });

  it('does not branch a message when the source conversation Group is denied', async () => {
    db.getMessage.mockResolvedValue({
      messageId: 'message-1',
      conversationId: 'conversation-outside-scope',
      isCreatedByUser: false,
      content: [{ agentId: 'agent-1', text: 'source' }],
    });
    mockLeafExistingConversation.mockImplementation((req, res) => {
      mockLeafBoundConversationIds.push(req.params.streamId);
      return res.status(403).json({ error_code: 'CONVERSATION_SCOPE_NOT_USABLE' });
    });

    const response = await request(app)
      .post('/api/messages/branch')
      .set('x-test-leaf', '1')
      .send({ messageId: 'message-1', agentId: 'agent-1' });

    expect(response.status).toBe(403);
    expect(mockLeafBoundConversationIds).toEqual(['conversation-outside-scope']);
    expect(mockIsSubagentThreadWriteBlocked).not.toHaveBeenCalled();
    expect(db.saveMessage).not.toHaveBeenCalled();
  });

  it('does not edit an artifact when its source conversation Group is denied', async () => {
    db.getMessage.mockResolvedValue({
      messageId: 'message-1',
      conversationId: 'conversation-outside-scope',
      text: 'before',
      content: [],
    });
    mockLeafExistingConversation.mockImplementation((req, res) => {
      mockLeafBoundConversationIds.push(req.params.streamId);
      return res.status(403).json({ error_code: 'CONVERSATION_SCOPE_NOT_USABLE' });
    });

    const response = await request(app)
      .post('/api/messages/artifact/message-1')
      .set('x-test-leaf', '1')
      .send({ index: 0, original: 'before', updated: 'after' });

    expect(response.status).toBe(403);
    expect(mockLeafBoundConversationIds).toEqual(['conversation-outside-scope']);
    expect(mockIsSubagentThreadWriteBlocked).not.toHaveBeenCalled();
    expect(db.saveMessage).not.toHaveBeenCalled();
  });

  it('does not read tool output when LEAF history scope denies the conversation', async () => {
    mockLeafHistoryPermits.mockImplementation((_req, res) => {
      res.status(403).json({ error_code: 'CONVERSATION_SCOPE_NOT_USABLE' });
      return false;
    });

    const response = await request(app)
      .get('/api/messages/conversation-outside-scope/message-1/parts/0?toolCallId=call-1')
      .set('x-test-leaf', '1');

    expect(response.status).toBe(403);
    expect(mockLeafHistoryVerify).not.toHaveBeenCalled();
    expect(mockToolCallPartRead).not.toHaveBeenCalled();
  });
});

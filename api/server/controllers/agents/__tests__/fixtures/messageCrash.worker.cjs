const { EventEmitter } = require('node:events');
const mongoose = require('mongoose');
const schema = require('@librechat/data-schemas');
const api = require('@librechat/api');
const {
  createAgentMessageHistoryMethods,
} = require('../../../../../../packages/data-schemas/src/methods/agentMessageHistory');
const {
  createMessageMethods,
} = require('../../../../../../packages/data-schemas/src/methods/message');
const { createModels } = require('../../../../../../packages/data-schemas/src/models');
const {
  createConversationMethods,
} = require('../../../../../../packages/data-schemas/src/methods/conversation');
const {
  createSocialReplyAttemptMethods,
} = require('../../../../../../packages/data-schemas/src/methods/socialReplyAttempt');
const {
  createAgentMessageFenceMethods,
} = require('../../../../../../packages/data-schemas/src/methods/agentMessageFence');
const {
  createAgentMessageFenceHost,
} = require('../../../../../../packages/api/src/social/messageFenceHost');
const {
  createDirectChatDelivery,
} = require('../../../../../../packages/api/src/social/directDelivery');
const {
  createOpenIMAgentChatSendPort,
} = require('../../../../../../packages/api/src/social/openIMAgentSend');
const { createAgentMessageTool } = require('../../../../../../packages/api/src/social/messageTool');
const {
  GenerationJobManagerClass,
} = require('../../../../../../packages/api/src/stream/GenerationJobManager');
const {
  InMemoryJobStore,
} = require('../../../../../../packages/api/src/stream/implementations/InMemoryJobStore');
const {
  InMemoryEventTransport,
} = require('../../../../../../packages/api/src/stream/implementations/InMemoryEventTransport');

test('isolated request owner reaches the accepted transport crash boundary', async () => {
  await mongoose.connect(process.env.RIVERCHAT_MESSAGE_CRASH_URI, { dbName: 'message_crash' });
  createModels(mongoose);
  const methods = createMessageMethods(mongoose);
  const conversations = createConversationMethods(mongoose);
  const owner = '507f1f77bcf86cd799439011';
  const conversation = {
    user: owner,
    conversationId: 'a1111111-1111-4111-8111-111111111111',
    agent_id: 'agent_staff',
    createdAt: new Date(),
  };
  await mongoose.connection.db.collection('conversations').insertOne(conversation);
  const manager = new GenerationJobManagerClass();
  manager.configure({
    jobStore: new InMemoryJobStore(),
    eventTransport: new InMemoryEventTransport(),
    isRedis: false,
  });
  manager.initialize();
  expect(manager.isRedis).toBe(false);
  jest.doMock('@librechat/api', () => ({
    ...api,
    GenerationJobManager: manager,
    checkAndIncrementPendingRequest: async () => ({ allowed: true }),
    decrementPendingRequest: async () => undefined,
    isScheduleFireRequest: () => false,
    exemptFromConcurrencyLimiter: () => false,
    isUnpersistedPreliminaryParent: async () => false,
  }));
  jest.doMock('~/server/cleanup', () => ({ disposeClient: () => undefined }));
  jest.doMock('~/cache', () => ({ logViolation: () => undefined }));
  jest.doMock('~/models', () => ({
    ...methods,
    getConvo: conversations.getConvo,
    getChatProject: async () => null,
    getProjectFiles: async () => [],
    isSubagentOwnerAdmissible: async () => true,
    appendConvoMessageReference: conversations.appendConvoMessageReference,
  }));
  jest.doMock('~/server/services/Schedules', () => ({
    recordScheduleOutcome: async () => true,
    isScheduleLive: async () => true,
  }));
  jest.doMock('~/server/services/Endpoints/agents/eventChildLease', () => ({
    acquireEventChildGenerationLease: async () => () => undefined,
  }));
  const controller = require('../../request');
  const attempts = createSocialReplyAttemptMethods(
    mongoose,
    async () => true,
    async () => true,
  );
  const delivery = createDirectChatDelivery({
    tenantId: 'synthetic-tenant',
    inOwnerScope: (_owner, _tenant, run) =>
      schema.tenantStorage.run({ tenantId: 'synthetic-tenant' }, run),
    inIdentityScope: (_tenant, run) => run(),
    attempts,
    resolve: async () => ({
      userId: owner,
      conversationId: 'd4444444-4444-4444-8444-444444444444',
      sessionHash: 'a'.repeat(64),
    }),
    send: async (message) => {
      // This collection represents the external service's accepted side effect, not app history.
      await mongoose.connection.db
        .collection('test_transport_receipts')
        .insertOne({ body: message.text, accepted: true });
      if (process.env.RIVERCHAT_MESSAGE_CRASH_AT === 'transport_accepted') process.exit(77);
      if (process.env.RIVERCHAT_MESSAGE_CRASH_AT === 'accepted_abort_late_save') {
        (await manager.getJob(conversation.conversationId)).abortController.abort();
      }
      return { serverMsgID: 'synthetic-server-id', clientMsgID: message.clientMsgID };
    },
  });
  const req = {
    user: { id: owner },
    body: {
      text: 'Perform synthetic work and report to Master.',
      messageId: 'b2222222-2222-4222-8222-222222222222',
      conversationId: 'a1111111-1111-4111-8111-111111111111',
      endpointOption: { endpoint: 'agents', modelOptions: { model: 'test-model' } },
    },
    config: {},
  };
  const res = new EventEmitter();
  Object.assign(res, {
    locals: { agentCommunicationSenderId: 'agent_staff' },
    headersSent: false,
    writableEnded: false,
    finished: false,
    destroyed: false,
    set: () => res,
    status: () => res,
    json: () => {
      res.headersSent = true;
      return res;
    },
  });
  api.createAgentMessageHistoryMiddleware({
    store: createAgentMessageHistoryMethods(mongoose),
    getJob: (streamId) => manager.getJob(streamId),
    isPrincipalActive: async () => true,
    isConversationDeleting:
      schema.createAgentConversationDeletionMethods(mongoose).isAgentConversationDeletionPending,
    saveMessage: methods.saveMessage,
    appendReference: conversations.appendConvoMessageReference,
  })(req, res, () => undefined);
  const client = {
    sender: 'Staff Agent',
    options: {},
    sendMessage: async (_text, options) => {
      const userMessage = {
        messageId: req.body.messageId,
        conversationId: 'a1111111-1111-4111-8111-111111111111',
        text: req.body.text,
        sender: 'User',
        isCreatedByUser: true,
        parentMessageId: '00000000-0000-0000-0000-000000000000',
      };
      const savedUser = await methods.saveMessage({ userId: owner }, userMessage);
      expect(savedUser).toMatchObject({
        messageId: userMessage.messageId,
        conversationId: userMessage.conversationId,
        user: owner,
      });
      const referenced = await conversations.appendConvoMessageReference(
        owner,
        userMessage.conversationId,
        String(savedUser._id),
      );
      expect(referenced.messages.map(String)).toContain(String(savedUser._id));
      options.onStart(userMessage, 'c3333333-3333-4333-8333-333333333333');
      const port = createOpenIMAgentChatSendPort({
        tenantId: 'synthetic-tenant',
        senderAgentId: 'agent_staff',
        masterAgentId: 'agent_master',
        turnId: req.body.messageId,
        isSocialAgentTrigger: false,
        getAgentTenantId: async () => 'synthetic-tenant',
        findAgentsByName: async () => [],
        authorizeAgentResource: async () => true,
        prepareHistory: async (payload) => {
          try {
            return await api.prepareAgentMessageHistoryForRequest(req, payload);
          } catch (error) {
            await mongoose.connection.db
              .collection('test_history_diagnostics')
              .insertOne({ code: error.message });
            throw error;
          }
        },
        reserveMessage: createAgentMessageFenceHost({
          tenantId: 'synthetic-tenant',
          ownerUserId: owner,
          conversationId: 'a1111111-1111-4111-8111-111111111111',
          senderAgentId: 'agent_staff',
          signingKey: 'b'.repeat(64),
          authorize: async () => true,
          createStore: (authorize, authorizeRelease) =>
            createAgentMessageFenceMethods(mongoose, authorize, authorizeRelease),
          inOwnerScope: (_owner, _tenant, run) =>
            schema.tenantStorage.run({ tenantId: 'synthetic-tenant' }, run),
        }),
        send: (message) => delivery.send(req, message),
      });
      const result = await createAgentMessageTool(port, 'agent_staff').invoke({
        type: 'tool_call',
        name: 'send_agent_message',
        id: 'synthetic-send-call',
        args: { recipient: 'Master Agent', message: 'Synthetic crash result' },
      });
      expect(JSON.parse(result.content)).toEqual({ status: 'accepted' });
      if (process.env.RIVERCHAT_MESSAGE_CRASH_AT === 'accepted_abort_late_save') {
        const saved = await methods.saveMessage(
          { userId: owner },
          {
            messageId: 'c3333333-3333-4333-8333-333333333333',
            conversationId: conversation.conversationId,
            parentMessageId: req.body.messageId,
            sender: 'Staff Agent',
            isCreatedByUser: false,
            unfinished: true,
            content: [{ type: 'text', text: 'Stale failure snapshot' }],
          },
          api.getAgentMessageHistorySaveOptions(req, 'c3333333-3333-4333-8333-333333333333'),
        );
        if (!saved) throw new Error('Late failure snapshot was not saved');
      }
      await mongoose.connection.db
        .collection('test_model_results')
        .insertOne({ output: result.content });
      process.exit(77);
    },
  };
  await controller(
    req,
    res,
    () => undefined,
    async () => ({ client }),
    null,
  );
  // The controller detaches generation after acknowledging startup. Keep the test alive
  // until transport exits the process, rather than tearing Jest down while Mongo writes run.
  await new Promise(() => {
    setTimeout(() => process.exit(78), 20000);
  });
});

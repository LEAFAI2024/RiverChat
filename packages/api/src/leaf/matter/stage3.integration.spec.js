const { createServer } = require('node:http');
const { createHash, randomUUID } = require('node:crypto');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const express = require('express');
const request = require('supertest');
const {
  createMatterPendingMethods,
} = require('../../../../data-schemas/src/methods/matterPending');
const { createMatterHost } = require('./host');
const { createMatterSignalTool, MATTER_SIGNAL_TOOL } = require('./signal');
const { createMatterClient } = require('./client');
const { createMatterReadRouter } = require('./http');
const { projectMatterCandidates } = require('./candidates');

const serviceRoot = process.env.MATTER_INTEGRATION_SERVICE_ROOT;
const url = process.env.MATTER_INTEGRATION_DATABASE_URL;
const integrationTest = url ? test : test.skip;

integrationTest(
  'same-turn proof and saved messages reach personal and Project lists over real isolated databases and HTTP',
  async () => {
    if (!serviceRoot) throw new Error('MATTER_INTEGRATION_SERVICE_ROOT_REQUIRED');
    const parsed = new URL(url);
    if (
      parsed.hostname !== '127.0.0.1' ||
      parsed.port !== '55439' ||
      parsed.pathname !== '/matter_e2e_20261126_01' ||
      parsed.username !== 'leaf_test'
    )
      throw new Error('MATTER_INTEGRATION_DATABASE_UNSAFE');
    const { Pool } = require(`${serviceRoot}/node_modules/pg`);
    const { migrateMatterDatabase } = require(`${serviceRoot}/src/migrate.ts`);
    const { createRiverChatReadHost } = require(`${serviceRoot}/src/read-host.ts`);
    const mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    mongoose.model(
      'Message',
      new mongoose.Schema({}, { strict: false, collection: 'matter_stage3_messages' }),
    );
    const pg = new Pool({ connectionString: url });
    const sourceInstance = 'integration-instance';
    const owner = {
      tenantId: `matter-stage3-${randomUUID()}`,
      riverUserId: 'matter-stage3-user',
      leafUserId: 'leaf-user',
      sessionId: 'session',
    };
    let server;
    try {
      await migrateMatterDatabase(pg);
      server = createServer(
        createRiverChatReadHost({
          pool: pg,
          serviceKey: 'r'.repeat(32),
          captureKey: 'w'.repeat(32),
          tenantId: owner.tenantId,
          sourceInstance,
        }),
      );
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (!address || typeof address === 'string')
        throw new Error('MATTER_TEST_SERVER_UNAVAILABLE');
      const call = createMatterClient({
        serviceUrl: `http://127.0.0.1:${address.port}`,
        serviceKey: 'r'.repeat(32),
        captureKey: 'w'.repeat(32),
        timeoutMs: 5000,
        fetch,
      });
      const deliveries = [];
      let offline = false;
      const trackedCall = async (input) => {
        if (input.method === 'CAPTURE') deliveries.push(input);
        if (offline) throw new Error('TEST_SERVICE_OFFLINE');
        return call(input);
      };
      const pendingStore = createMatterPendingMethods(mongoose);
      const sourceAccess = async () => ({ owner, projectId: '764' }); // Explicit auth boundary stub.
      const matter = createMatterHost({
        sourceInstance,
        pending: pendingStore,
        sourceAccess,
        call: trackedCall,
      });
      for (const target of ['personal', 'project']) {
        const conversationId = `conversation-${target}`;
        const sourceMessageId = `source-${target}`;
        const responseMessageId = `response-${target}`;
        const req = {};
        const pending = await matter.admit(req, {
          conversationId,
          sourceMessageId,
          responseMessageId,
          target,
          ...(target === 'project' ? { expectedProject: '764' } : {}),
        });
        const issues = [{ title: `Supplier ${target}`, intentSummary: 'Evaluate a new supplier' }];
        const args = JSON.stringify({ issues });
        const result = await createMatterSignalTool({
          onExecuted: (values, id) => matter.prove(req, pending, values, id),
        }).invoke(
          { issues },
          { toolCall: { id: `call-${target}`, name: MATTER_SIGNAL_TOOL, args: { issues } } },
        );
        const output = typeof result === 'string' ? result : result.content;
        await mongoose.models.Message.create([
          {
            tenantId: owner.tenantId,
            user: owner.riverUserId,
            conversationId,
            messageId: sourceMessageId,
            isCreatedByUser: true,
            text: `Please evaluate ${target}`,
          },
          {
            tenantId: owner.tenantId,
            user: owner.riverUserId,
            conversationId,
            messageId: responseMessageId,
            parentMessageId: sourceMessageId,
            isCreatedByUser: false,
            content: [
              {
                type: 'tool_call',
                tool_call: { id: `call-${target}`, name: MATTER_SIGNAL_TOOL, args, output },
              },
            ],
          },
        ]);
        await matter.finish(req, pending);
        const context = {
          owner,
          scope:
            target === 'personal'
              ? { type: 'personal', id: owner.riverUserId }
              : { type: 'community', id: '764', sourceInstance },
        };
        let sourceAllowed = true;
        const app = express();
        app.use(
          createMatterReadRouter({
            requireAuth: (_req, _res, next) => next(),
            authorize: async () => {},
            resolve: async () => context,
            call,
            projectCandidates: async (_req, ctx) => {
              const response = await call({ method: 'CANDIDATES', context: ctx });
              if (response.status !== 200) throw new Error('CANDIDATES_FAILED');
              return projectMatterCandidates(response.body.items, {
                tenantId: owner.tenantId,
                actorId: owner.riverUserId,
                sourceInstance,
                authorizeSource: async () => (sourceAllowed ? 'allowed' : 'denied'),
                getMatterSource: pendingStore.getMatterSource,
              });
            },
          }),
        );
        const response = await request(app)
          .get(`/${target}`)
          .set(target === 'project' ? { 'X-Matter-Expected-Project': '764' } : {})
          .expect(200);
        expect(response.body.items.map((item) => item.title)).toContain(`Supplier ${target}`);
        expect(response.body.total).toBe(1);
        const delivery = deliveries[deliveries.length - 1];
        expect(delivery).toBeDefined();
        expect((await call(delivery)).status).toBe(200);
        const replayList = await request(app)
          .get(`/${target}`)
          .set(target === 'project' ? { 'X-Matter-Expected-Project': '764' } : {})
          .expect(200);
        expect(replayList.body.total).toBe(1);
        sourceAllowed = false;
        const revokedList = await request(app)
          .get(`/${target}`)
          .set(target === 'project' ? { 'X-Matter-Expected-Project': '764' } : {})
          .expect(200);
        expect(revokedList.body.total).toBe(0);
        sourceAllowed = true;

        const missingSource = `${sourceMessageId}-missing`;
        const missingResponse = `${responseMessageId}-missing`;
        const missing = await matter.admit(req, {
          conversationId,
          sourceMessageId: missingSource,
          responseMessageId: missingResponse,
          target,
          ...(target === 'project' ? { expectedProject: '764' } : {}),
        });
        await mongoose.models.Message.create([
          {
            tenantId: owner.tenantId,
            user: owner.riverUserId,
            conversationId,
            messageId: missingSource,
            isCreatedByUser: true,
            text: 'No signal',
          },
          {
            tenantId: owner.tenantId,
            user: owner.riverUserId,
            conversationId,
            messageId: missingResponse,
            parentMessageId: missingSource,
            isCreatedByUser: false,
            content: [],
          },
        ]);
        await expect(matter.finish(req, missing)).rejects.toThrow('MATTER_SIGNAL_INVALID');

        const retrySource = `${sourceMessageId}-retry`;
        const retryResponse = `${responseMessageId}-retry`;
        const retry = await matter.admit(req, {
          conversationId,
          sourceMessageId: retrySource,
          responseMessageId: retryResponse,
          target,
          ...(target === 'project' ? { expectedProject: '764' } : {}),
        });
        const retryIssues = [
          { title: `Recovered ${target}`, intentSummary: 'Follow up after service recovery' },
        ];
        const retryId = `retry-${target}`;
        const retryResult = await createMatterSignalTool({
          onExecuted: (values, id) => matter.prove(req, retry, values, id),
        }).invoke(
          { issues: retryIssues },
          { toolCall: { id: retryId, name: MATTER_SIGNAL_TOOL, args: { issues: retryIssues } } },
        );
        await mongoose.models.Message.create([
          {
            tenantId: owner.tenantId,
            user: owner.riverUserId,
            conversationId,
            messageId: retrySource,
            isCreatedByUser: true,
            text: 'Resume after outage',
          },
          {
            tenantId: owner.tenantId,
            user: owner.riverUserId,
            conversationId,
            messageId: retryResponse,
            parentMessageId: retrySource,
            isCreatedByUser: false,
            content: [
              {
                type: 'tool_call',
                tool_call: {
                  id: retryId,
                  name: MATTER_SIGNAL_TOOL,
                  args: JSON.stringify({ issues: retryIssues }),
                  output: typeof retryResult === 'string' ? retryResult : retryResult.content,
                },
              },
            ],
          },
        ]);
        offline = true;
        await expect(matter.finish(req, retry)).rejects.toThrow('TEST_SERVICE_OFFLINE');
        offline = false;
        await matter.recover(req, conversationId);
        const recovered = await request(app)
          .get(`/${target}`)
          .set(target === 'project' ? { 'X-Matter-Expected-Project': '764' } : {})
          .expect(200);
        expect(recovered.body.items.map((item) => item.title)).toContain(`Recovered ${target}`);
        expect(recovered.body.total).toBe(2);
        expect(createHash('sha256').update(`Please evaluate ${target}`).digest('hex')).toHaveLength(
          64,
        );
      }
    } finally {
      if (server)
        await new Promise((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        );
      await pg.end();
      await mongoose.disconnect();
      await mongo.stop();
    }
  },
  60000,
);

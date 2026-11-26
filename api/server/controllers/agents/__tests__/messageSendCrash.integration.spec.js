const path = require('node:path');

// Verifies the sender history barrier at two process-crash windows.
// The provider executor is controlled; request, memory jobs, Message writes, attempt
// records and send fences use candidate source. This does not cover AgentClient/HITL.

if (process.env.RIVERCHAT_MESSAGE_CRASH_WORKER === '1') {
  require('./fixtures/messageCrash.worker.cjs');
} else {
  const { spawn } = require('node:child_process');
  const mongoose = require('mongoose');
  const { MongoMemoryServer } = require('mongodb-memory-server');

  it.each(['transport_accepted', 'tool_result_accepted', 'accepted_abort_late_save'])(
    'inspects sender persistence after hard exit at %s',
    async (crashAt) => {
      const systemBinary = process.env.MONGOMS_SYSTEM_BINARY;
      if (!systemBinary || !require('node:fs').existsSync(systemBinary)) {
        throw new Error('This isolated test requires a registered existing MONGOMS_SYSTEM_BINARY');
      }
      const server = await MongoMemoryServer.create({ binary: { systemBinary } });
      const db = new mongoose.Mongoose();
      let child;
      try {
        await db.connect(server.getUri(), { dbName: 'message_crash' });
        const exit = await new Promise((resolve, reject) => {
          child = spawn(
            process.execPath,
            [
              require.resolve('jest/bin/jest'),
              '--config',
              path.join(__dirname, 'fixtures/messageCrash.jest.cjs'),
              '--runInBand',
              '--coverage=false',
              '--runTestsByPath',
              __filename,
            ],
            {
              cwd: path.resolve(__dirname, '../../../..'),
              windowsHide: true,
              env: {
                ...process.env,
                RIVERCHAT_MESSAGE_CRASH_WORKER: '1',
                RIVERCHAT_MESSAGE_CRASH_URI: server.getUri(),
                RIVERCHAT_MESSAGE_CRASH_AT: crashAt,
              },
              stdio: ['ignore', 'pipe', 'pipe'],
            },
          );
          let diagnostic = '';
          child.stdout.on('data', (chunk) => {
            diagnostic += chunk.toString();
          });
          child.stderr.on('data', (chunk) => {
            diagnostic += chunk.toString();
          });
          const timeout = setTimeout(() => {
            child.kill();
            reject(new Error(`Isolated message crash worker timed out: ${diagnostic}`));
          }, 180000);
          child.once('error', reject);
          child.once('close', (code) => {
            clearTimeout(timeout);
            resolve({ code, diagnostic });
          });
        });
        if (exit.code !== 77)
          throw new Error(`Worker did not reach crash boundary: ${exit.diagnostic}`);
        const transport = await db.connection.db.collection('test_transport_receipts').findOne({});
        if (!transport)
          throw new Error(
            `Transport was never invoked: ${JSON.stringify(await db.connection.db.collection('test_history_diagnostics').find({}).toArray())}`,
          );
        expect(transport).toMatchObject({ body: 'Synthetic crash result', accepted: true });
        const attempts = await db.connection.db
          .collection('socialreplyattempts')
          .find({})
          .toArray();
        expect(attempts).toHaveLength(1);
        expect(attempts[0].state).toBe(crashAt === 'transport_accepted' ? 'sending' : 'accepted');
        if (crashAt !== 'transport_accepted') {
          const result = await db.connection.db.collection('test_model_results').findOne({});
          expect(JSON.parse(result.output)).toEqual({ status: 'accepted' });
        }
        const senderRows = await db.connection.db
          .collection('messages')
          .find({ conversationId: 'a1111111-1111-4111-8111-111111111111' })
          .toArray();
        expect(senderRows).toHaveLength(2);
        const userRow = senderRows.find((row) => row.isCreatedByUser === true);
        const responseRow = senderRows.find((row) => row.isCreatedByUser === false);
        expect(userRow).toMatchObject({
          messageId: 'b2222222-2222-4222-8222-222222222222',
          user: '507f1f77bcf86cd799439011',
          text: 'Perform synthetic work and report to Master.',
          isCreatedByUser: true,
        });
        expect(userRow.tenantId).toBeUndefined();
        const conversation = await db.connection.db
          .collection('conversations')
          .findOne({ conversationId: 'a1111111-1111-4111-8111-111111111111' });
        expect(conversation.messages.map(String)).toEqual(
          expect.arrayContaining([String(userRow._id), String(responseRow._id)]),
        );
        expect(responseRow).toMatchObject({
          messageId: 'c3333333-3333-4333-8333-333333333333',
          parentMessageId: userRow.messageId,
          unfinished: true,
        });
        expect(responseRow.agentMessageHistory).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              senderAgentId: 'agent_staff',
              toolCallId: 'synthetic-send-call',
            }),
          ]),
        );
        const part = responseRow.content.find(
          (item) => item.tool_call?.id === 'synthetic-send-call',
        );
        expect(JSON.parse(part.tool_call.args)).toEqual({
          recipient: 'Master Agent',
          message: 'Synthetic crash result',
        });
        if (crashAt !== 'transport_accepted') {
          expect(JSON.parse(part.tool_call.output)).toEqual({ status: 'accepted' });
          expect(part.tool_call.runStepStatus).toBe('completed');
        } else {
          expect(part.tool_call.runStepStatus).toBe('running');
          expect(JSON.parse(part.tool_call.output)).toEqual({
            status: 'unknown',
            code: 'SEND_OUTCOME_UNCONFIRMED',
          });
        }
        expect(JSON.stringify(attempts)).not.toContain('Synthetic crash result');
        const fences = await db.connection.db.collection('agentmessagefences').find({}).toArray();
        expect(fences).toHaveLength(1);
        expect(fences[0].payloadHmac).toMatch(/^[a-f0-9]{64}$/);
        expect(JSON.stringify(fences)).not.toContain('Synthetic crash result');
      } finally {
        if (child && child.exitCode === null) {
          await new Promise((resolve) => {
            child.once('close', resolve);
            child.kill();
          });
        }
        await db.disconnect();
        await server.stop();
      }
    },
    240000,
  );
}

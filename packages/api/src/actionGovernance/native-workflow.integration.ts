import { Pool } from 'pg';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import mongoose, { Schema } from 'mongoose';
import { test, before, after } from 'node:test';
import { MemorySaver } from '@langchain/langgraph';
import { Run, Providers, FakeChatModel } from '@librechat/agents';
import { HumanMessage } from '@librechat/agents/langchain/messages';
import { actionGovernanceConfigSchema, actionLogItemSchema } from 'librechat-data-provider';
import {
  createActionGovernanceMethods,
  createOwnedNativeUserInstructionMethods,
  WhatsAppActionOutbox,
  tenantStorage,
} from '@librechat/data-schemas';
import type { Agents, WhatsAppSendRequest } from 'librechat-data-provider';
import type { WhatsAppSendProvider } from '../leaf/whatsapp/sendProvider';
import type { WhatsAppBinding } from '../leaf/whatsapp/types';
import { buildHITLRunWiring, buildToolApprovalExecutionConfig } from '../agents/hitl/runtime';
import { InMemoryEventTransport } from '../stream/implementations/InMemoryEventTransport';
import { bindConsumedActionApprovals, mergeActionApprovalHooks } from './approval';
import { InMemoryJobStore } from '../stream/implementations/InMemoryJobStore';
import { GenerationJobManagerClass } from '../stream/GenerationJobManager';
import { createWhatsAppActionTools } from '../leaf/whatsapp/action-tools';
import { bindActionTurn, bindActionPersistence } from './turn';
import { createWhatsAppActionGovernance } from './whatsapp';
import { buildPendingAction } from '../agents/hitl/policy';
import { WhatsAppManualSend } from '../leaf/whatsapp/send';
import { composeActionTerminalHandler } from './terminal';
import { WhatsAppStore } from '../leaf/whatsapp/store';
import { bindWhatsAppActionRequest } from './request';
import { ActionDelivery } from './delivery';

// Same isolated SQL identity as sendAudit.postgres.integration.ts. Neither URL may name live storage.
if (!process.env.WHATSAPP_SEND_AUDIT_TEST_URL)
  throw new Error('NATIVE_WORKFLOW_SQL_TEST_URL_REQUIRED');
const sqlURL = new URL(process.env.WHATSAPP_SEND_AUDIT_TEST_URL);
if (
  !['postgres:', 'postgresql:'].includes(sqlURL.protocol) ||
  sqlURL.hostname !== 'wa-send-audit-postgres' ||
  sqlURL.pathname !== '/wa_send_audit_synthetic'
)
  throw new Error('NATIVE_WORKFLOW_SQL_NOT_ISOLATED');
if (!process.env.WHATSAPP_NATIVE_WORKFLOW_MONGO_TEST_URL)
  throw new Error('NATIVE_WORKFLOW_MONGO_TEST_URL_REQUIRED');
const mongoURL = new URL(process.env.WHATSAPP_NATIVE_WORKFLOW_MONGO_TEST_URL);
if (
  mongoURL.protocol !== 'mongodb:' ||
  mongoURL.hostname !== 'wa-native-workflow-mongo' ||
  mongoURL.pathname !== '/wa_native_workflow_synthetic'
)
  throw new Error('NATIVE_WORKFLOW_MONGO_NOT_ISOLATED');

interface NativeConversation {
  tenantId?: string;
  user: string;
  conversationId: string;
}
interface NativeMessage extends NativeConversation {
  messageId: string;
  text: string;
  isCreatedByUser: boolean;
  unfinished: boolean;
  error: boolean;
  isTemporary: boolean;
  createdAt: Date;
}
const db = new mongoose.Mongoose();
db.set('bufferCommands', false);
const conversations = db.model<NativeConversation>(
  'Conversation',
  new Schema<NativeConversation>({ tenantId: String, user: String, conversationId: String }),
);
const messages = db.model<NativeMessage>(
  'Message',
  new Schema<NativeMessage>({
    tenantId: String,
    user: String,
    conversationId: String,
    messageId: String,
    text: String,
    isCreatedByUser: Boolean,
    unfinished: Boolean,
    error: Boolean,
    isTemporary: Boolean,
    createdAt: Date,
  }),
);
const pool = new Pool({ connectionString: sqlURL.toString(), max: 8 });
const outbox = new WhatsAppActionOutbox(pool);
const logs = createActionGovernanceMethods(db);
const sources = createOwnedNativeUserInstructionMethods(db);
let governance: ReturnType<typeof createWhatsAppActionGovernance> | undefined;
let nativeManager: GenerationJobManagerClass | undefined;

before(async () => {
  // The isolated Mongo service must enable test commands; disable driver retries so the fault is observable.
  await db.connect(mongoURL.toString(), { retryReads: false, retryWrites: false });
  await outbox.bootstrap();
  // Run exclusively, like the existing send-audit suite sharing this explicitly synthetic SQL database.
  await pool.query('TRUNCATE leaf_whatsapp.action_outbox RESTART IDENTITY');
});
after(async () => {
  try {
    await governance?.close();
  } finally {
    try {
      await nativeManager?.destroy();
    } finally {
      try {
        if (db.connection.readyState === 1) {
          await db.connection
            .db!.admin()
            .command({ configureFailPoint: 'failCommand', mode: 'off' });
          await db.connection.dropDatabase();
        }
      } finally {
        await Promise.all([db.disconnect(), pool.end()]);
      }
    }
  }
});

test('edited native approval sends once and durably reports the original instruction through SQL and Mongo', async () => {
  await tenantStorage.run(
    { tenantId: 'synthetic-workflow-identity', nativeDataScope: { kind: 'absent' } },
    async () => {
      // Deliberately named business identity with absent native content scope, as supported by production.
      const tenantId = 'synthetic-workflow-identity';
      const userId = new mongoose.Types.ObjectId().toString();
      const conversationId = randomUUID();
      const assistantMessageId = randomUUID();
      const instructionMessageId = randomUUID();
      const groupId = '764';
      const toolName = 'leaf_company_whatsapp_send';
      const agentId = 'synthetic-workflow-agent';
      const originalText =
        '  Send a birthday greeting to the selected synthetic contact.\nKeep this instruction.  ';
      const finalText = '  人類確認的最終文字：生日快樂。\nPreserve my exact whitespace.  ';
      const binding: WhatsAppBinding = {
        tenantId,
        riverUserId: userId,
        accountId: randomUUID(),
        label: 'Synthetic workflow only',
        storePath: join(tmpdir(), `native-workflow-${randomUUID()}`),
        timeZone: 'UTC',
      };
      const proposed = {
        groupId,
        accountId: binding.accountId,
        chatId: '60123456789@s.whatsapp.net',
        text: 'Synthetic AI draft before human editing',
      };
      const manager = new GenerationJobManagerClass({
        jobStore: new InMemoryJobStore({ ttlAfterComplete: 60000 }),
        eventTransport: new InMemoryEventTransport(),
        cleanupOnComplete: false,
      });
      nativeManager = manager;
      manager.initialize();
      const produced = await manager.createJob(conversationId, userId, conversationId, {
        initialMetadata: { responseMessageId: assistantMessageId },
      });
      const epoch = produced.createdAt;
      const scope = {
        userId,
        conversationId,
        assistantMessageId,
        runEpoch: epoch,
        generationTenantId: tenantId,
      };
      const job = await manager.getJobStore().getJob(conversationId);
      assert.ok(job);
      assert.equal(
        job.tenantId,
        tenantId,
        'the real producer must retain identity tenant ownership',
      );
      const failures: string[] = [];
      const configured = actionGovernanceConfigSchema.parse({
        whatsAppActions: {
          enabled: true,
          outboxFlushIntervalMs: 3600000,
          outboxRecoveryIntervalMs: 3600000,
          outboxRetryDelayMs: 100,
        },
      });
      const generation = manager;
      governance = createWhatsAppActionGovernance({
        tenantId,
        pool,
        ready: Promise.resolve(),
        generation,
        dependencies: {
          store: logs,
          sources,
          generation,
          loadConfig: async () => ({ config: { actionGovernance: configured } }),
        },
        reportFailure: (code) => failures.push(code),
      });
      const active = governance;
      manager.setTerminalHostActionHandler(
        composeActionTerminalHandler(async () => {
          throw new Error('NON_WHATSAPP_HOST_NOT_PART_OF_THIS_CASE');
        }, active.terminalHandler),
      );
      await active.ensureReady();
      await conversations.create({ user: userId, conversationId });
      const saved = messages.create({
        user: userId,
        conversationId,
        messageId: instructionMessageId,
        text: originalText,
        isCreatedByUser: true,
        unfinished: false,
        error: false,
        isTemporary: false,
        createdAt: new Date(epoch - 1000),
      });
      const runEvents = async () => {
        const rows = await pool.query<{ payload: string }>(
          'SELECT payload FROM leaf_whatsapp.action_outbox WHERE tenant_id=$1 AND user_id=$2 ORDER BY id',
          [tenantId, userId],
        );
        return rows.rows.map((row) => actionLogItemSchema.parse(JSON.parse(row.payload)));
      };
      const dispatched: WhatsAppSendRequest[] = [];
      let providerCalls = 0;
      const providerChecks: Array<Record<string, boolean>> = [];
      const provider: WhatsAppSendProvider = {
        prepare: async () => {},
        send: async (_binding, input, beforeDispatch) => {
          providerCalls++;
          await beforeDispatch();
          const events = await runEvents();
          const approval = events.find((event) => event.eventType === 'approval_recorded');
          const fence = events.find((event) => event.eventType === 'action_started');
          providerChecks.push({
            approvalRecorded: approval?.approvalStatus === 'approved',
            exactHumanText: approval?.content === finalText,
            fencePresent: fence !== undefined,
            approvalBeforeFence: events.indexOf(approval!) < events.indexOf(fence!),
            actorMatches: approval?.actorId === userId,
            exactSendText: input.text === finalText,
          });
          assert.equal(approval?.approvalStatus, 'approved');
          assert.equal(approval?.content, finalText);
          assert.ok(fence, 'real SQL dispatch fence must exist before external transport');
          assert.ok(events.indexOf(approval!) < events.indexOf(fence));
          assert.equal(approval?.actorId, userId);
          assert.equal(input.text, finalText);
          dispatched.push(input);
          return {
            id: 'synthetic-workflow-provider-acceptance',
            to: input.chatId,
            providerHistory: 'stored',
          };
        },
      };
      const sender = new WhatsAppManualSend(pool, provider);
      await sender.bootstrap();
      const archive = new WhatsAppStore(pool);
      await archive.ensureAccount(binding, 'off');
      await archive.capture(binding, binding.accountId, {
        sourceCursor: 1,
        removals: [],
        messages: [
          {
            id: 'synthetic-contact-proof',
            chatId: proposed.chatId,
            timestamp: new Date(epoch - 1000).toISOString(),
            fromMe: false,
            text: 'Synthetic source contact',
          },
        ],
      });
      const saver = new MemorySaver();
      const initialResponse = {},
        resumedResponse = {};
      const runConfig = {
        configurable: {
          thread_id: conversationId,
          user_id: userId,
          ...buildToolApprovalExecutionConfig(assistantMessageId, epoch),
        },
        streamMode: 'values' as const,
        version: 'v2' as const,
      };
      const build = async (response: object) => {
        const port = bindWhatsAppActionRequest({
          response,
          userId,
          tenantId,
          generationTenantId: tenantId,
          sources,
          execution: active.execution,
          photoSendEnabled: async () => true,
          authorize: async (operation, requestedGroup) => {
            assert.equal(operation, 'send');
            assert.equal(requestedGroup, groupId);
            return {
              tenantId,
              riverUserId: userId,
              leafUserId: 'synthetic-leaf-principal',
              sessionId: 'synthetic-session',
            };
          },
          // Synthetic authority for this isolated native-workflow fixture only.
          assertCapability: async (requestedGroup, context) => {
            assert.equal(requestedGroup, groupId);
            if (context?.authorize) {
              const principal = await context.authorize();
              assert.equal(principal.tenantId, tenantId);
              assert.equal(principal.riverUserId, userId);
            }
          },
          markRun: active.markRun,
          assertRunReady: active.assertRunReady,
          read: async () => {
            throw new Error('READ_NOT_PART_OF_THIS_SEND_CASE');
          },
          send: async (input, clientRequestId, audit, assertReady) => {
            assert.ok('text' in input);
            return sender.send(
              binding,
              { chatId: input.chatId, text: input.text, clientRequestId },
              async () =>
                assertReady({
                  authorize: async () => ({
                    tenantId,
                    riverUserId: userId,
                    leafUserId: 'synthetic-leaf-principal',
                    sessionId: 'synthetic-session',
                  }),
                }),
              async () => {},
              audit,
            );
          },
        });
        const wiring = buildHITLRunWiring(
          { enabled: true, mode: 'bypass', allow: [toolName], ask: [], deny: [] },
          {},
          [],
          mergeActionApprovalHooks(response, [], scope),
        );
        assert.ok(wiring);
        const llmConfig = {
          provider: Providers.OPENAI,
          model: 'synthetic-no-network',
          apiKey: 'synthetic-no-network',
          streaming: true,
          streamUsage: false,
        };
        const run = await Run.create({
          runId: 'synthetic-workflow-run',
          graphConfig: {
            type: 'standard',
            llmConfig,
            agents: [
              {
                agentId,
                provider: Providers.OPENAI,
                endpoint: Providers.OPENAI,
                clientOptions: llmConfig,
                instructions: 'Execute the isolated scripted test only.',
                tools: createWhatsAppActionTools(port, agentId, 20000),
              },
            ],
            compileOptions: { checkpointer: saver },
          },
          returnContent: true,
          tokenCounter: (value) => String(value).length,
          indexTokenCountMap: {},
          humanInTheLoop: { enabled: true },
          hooks: wiring.hooks,
        });
        assert.ok(run.Graph);
        run.Graph.overrideModel = new FakeChatModel({
          responses: ['Synthetic done'],
          toolCalls: [{ name: toolName, args: proposed, id: 'workflow-call', type: 'tool_call' }],
        });
        return run;
      };
      assert.equal(bindActionTurn(initialResponse, { ...scope, instructionMessageId }).ok, true);
      bindActionPersistence(
        initialResponse,
        saved.then((message) => ({ message: message.toObject() })),
      );
      const first = await build(initialResponse);
      await first.processStream({ messages: [new HumanMessage(originalText)] }, runConfig);
      const interrupt = first.getInterrupt();
      assert.equal(interrupt?.payload.type, 'tool_approval');
      assert.equal(dispatched.length, 0);
      const payload = interrupt!.payload as Agents.ToolApprovalInterruptPayload;
      assert.deepEqual(payload.review_configs[0].allowed_decisions, ['approve', 'reject', 'edit']);
      const originalArguments = payload.action_requests[0].arguments;
      assert.ok(originalArguments && typeof originalArguments === 'object');
      assert.equal(Array.isArray(originalArguments), false);
      const approvedInput = { ...originalArguments, text: finalText };
      const decision = { type: 'edit' as const, updatedInput: approvedInput };
      const resumed = await build(resumedResponse);
      const pendingAction = buildPendingAction(payload, {
        streamId: conversationId,
        conversationId,
        responseMessageId: assistantMessageId,
      });
      assert.equal(
        await manager.approvals.pause(conversationId, pendingAction, {
          expectedCreatedAt: epoch,
        }),
        true,
      );
      const claimWon = await manager.approvals.resolve(
        conversationId,
        pendingAction.actionId,
        {
          providerExecutionId: 'synthetic-claimed-segment',
        },
        epoch,
      );
      assert.equal(claimWon, true);
      await bindConsumedActionApprovals(
        resumedResponse,
        {
          ...scope,
          claimWon,
          providerExecutionId: 'synthetic-claimed-segment',
          pendingAction,
          decisions: { 'workflow-call': decision },
        },
        () => manager.getJobStore().getJob(conversationId),
      );
      const resumedContent = await resumed.resume({ 'workflow-call': decision }, runConfig);
      const events = await runEvents();
      const sendRows = await pool.query<{
        state: string;
        error_code: string | null;
        client_request_id: string;
      }>(
        'SELECT state,error_code,client_request_id FROM leaf_whatsapp.manual_sends WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3',
        [tenantId, userId, binding.accountId],
      );
      assert.equal(
        dispatched.length,
        1,
        JSON.stringify({
          stage: 'after_native_edit_resume',
          providerCalls,
          providerChecks,
          resumedContentType: typeof resumedContent,
          resumedContent,
          interrupt: resumed.getInterrupt(),
          events: events.map((event) => ({
            eventType: event.eventType,
            actionId: event.actionId,
            status: event.status,
            approvalStatus: event.approvalStatus,
            executionEvidence: event.executionEvidence,
          })),
          sends: sendRows.rows,
          failures,
        }),
      );
      assert.equal(dispatched[0].text, finalText);
      const plan = events.find((event) => event.eventType === 'action_planned');
      const approval = events.find((event) => event.eventType === 'approval_recorded');
      const terminal = events.find((event) => event.eventType === 'action_completed');
      assert.ok(plan && approval && terminal);
      assert.equal(JSON.parse(plan.content!).text, proposed.text);
      assert.equal(approval.contentOrigin, 'human_edited_ai_draft');
      assert.equal(approval.content, finalText);
      assert.equal(approval.actionId, terminal.actionId);
      assert.equal(terminal.actionId, plan.actionId);
      assert.equal(terminal.attempt, 1);
      assert.equal(JSON.parse(terminal.executionEvidence!).delivery, 'not_confirmed');
      assert.equal(JSON.parse(terminal.executionEvidence!).read, 'not_confirmed');
      assert.equal(
        JSON.parse(terminal.executionEvidence!).providerMessageId,
        'synthetic-workflow-provider-acceptance',
      );
      assert.equal(
        JSON.parse(terminal.executionEvidence!).clientRequestId,
        dispatched[0].clientRequestId,
      );

      // Real Mongo command failure, not a mocked append/outbox. A separate worker retries the durable row.
      assert.ok(db.connection.db);
      await db.connection.db.admin().command({
        configureFailPoint: 'failCommand',
        mode: { times: 1 },
        data: { failCommands: ['find'], errorCode: 2 },
      });
      await manager.completeJob(conversationId, undefined, epoch);
      const completed = await manager.getJobStore().getJob(conversationId);
      assert.ok(completed);
      assert.notEqual(completed.terminalHostActionPending, true);
      assert.ok(failures.includes('ACTION_LOG_DELIVERY_FAILED'));
      await pool.query(
        'UPDATE leaf_whatsapp.action_outbox SET available_at=clock_timestamp() WHERE tenant_id=$1 AND user_id=$2 AND delivered_at IS NULL',
        [tenantId, userId],
      );
      const delivery = new ActionDelivery({
        outbox,
        append: logs.appendActionLogEvent,
        options: async () => ({ batchSize: 50, leaseMs: 30000, retryDelayMs: 100 }),
        reportFailure: (code) => failures.push(code),
      });
      try {
        for (let index = 0; index < events.length + 2; index++) {
          const result = await delivery.drain();
          assert.equal(result.pending, 0);
          if (result.claimed === 0) break;
        }
      } finally {
        await delivery.close();
      }
      const persisted = await logs.listActionLogEvents({
        tenantId,
        userId,
        projectId: groupId,
        authorizedProjectIds: [groupId],
        limit: 100,
      });
      const instruction = persisted.items.find((event) => event.eventType === 'instruction');
      const report = persisted.items.find((event) => event.eventType === 'report_recorded');
      assert.equal(instruction?.content, originalText);
      assert.equal(report?.reportedOutcome, 'completed');
      assert.equal(JSON.parse(report!.content!).externalNotification, 'not_sent');
      assert.deepEqual(JSON.parse(report!.content!).recipientUserIds, [userId]);
      assert.equal(JSON.parse(report!.content!).terminalEventId, terminal.eventId);
      assert.equal(
        persisted.items.filter((event) => event.eventType === 'action_completed').length,
        1,
      );
      assert.equal(
        new Set(persisted.items.map((event) => event.eventId)).size,
        persisted.items.length,
      );
      assert.equal(persisted.items.length, events.length);
      assert.equal((await outbox.claim({ batchSize: 50, leaseMs: 30000 })).length, 0);
      assert.equal(
        (
          await sender.send(
            binding,
            dispatched[0],
            async () => {},
            async () => {},
          )
        ).status,
        'sent',
      );
      assert.equal(
        dispatched.length,
        1,
        'audit delivery, terminal reconciliation and ledger replay must never resend',
      );
    },
  );
});

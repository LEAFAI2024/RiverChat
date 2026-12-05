import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { tool } from '@librechat/agents/langchain/tools';
import { createCapabilityWorkSessionRuntime, tenantStorage } from '@librechat/data-schemas';
import { TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY } from '@librechat/agents';
import type { ToolExecuteResult } from '@librechat/agents';
import type { ActionLogItem } from 'librechat-data-provider';
import type { WhatsAppCapabilityRequestServices } from '../src/leaf/whatsapp/capabilityModule';
import {
  readWhatsAppWorkSessionEvidence,
  resolveWhatsAppWorkSessionCapabilityEvidence,
  workSessionExecutionEvidence,
} from '../src/leaf/whatsapp/workSessionEvidence';
import { createWhatsAppWorkSessionAuthorities } from '../src/leaf/whatsapp/workSessionAuthority';
import { whatsappCapabilityModuleIdentity } from '../src/leaf/whatsapp/capabilityModule';
import { whatsappActionInputs } from '../src/leaf/whatsapp/action-tools';
import { createAgentChatCapabilityExecution } from '../src/agents/chatCapabilityExecution';
import { createToolExecuteHandler } from '../src/agents/handlers';
import { bindNativeDataScope } from '../src/middleware/tenant';

const tenantId = 'identity-wa-pilot-test';
const userId = 'wa-pilot-test-user';
const nativeDataScope = { kind: 'tenant' as const, tenantId: 'native-wa-pilot-test' };
const conversationId = 'wa-pilot-chat';
const runId = 'wa-pilot-run';
const agentId = 'wa-pilot-agent';
const runEpoch = 12345;
const toolName = whatsappCapabilityModuleIdentity.descriptor.toolName;

it('runs the authenticated WhatsApp tool through the host and seals separate Mongo receipts', async () => {
  const mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  const db = new mongoose.Mongoose();
  try {
    await db.connect(mongo.getUri('wa_chat_worksession_test'));
    const runtime = createCapabilityWorkSessionRuntime(db, {
      maxRuns: 10,
      maxOperations: 10,
      maxAttempts: 10,
      cleanupReserve: 2,
    });
    const request = { requestId: 'wa-pilot-request', user: { id: userId, tenantId } };
    bindNativeDataScope(request, nativeDataScope);

    const owner = {
      tenantId: nativeDataScope.tenantId,
      riverUserId: userId,
      leafUserId: 'leaf-id',
      sessionId: 'session-id',
    };
    const authorize = async () => owner;
    const outbox = db.connection.collection<ActionLogItem>('synthetic_native_outbox');
    const reader = {
      get: async ({
        eventId,
        tenantId: scopeTenant,
        userId: scopeUser,
      }: {
        eventId: string;
        tenantId: string;
        userId: string;
      }) =>
        scopeTenant === owner.tenantId && scopeUser === userId ? outbox.findOne({ eventId }) : null,
      listRun: async ({
        tenantId: scopeTenant,
        userId: scopeUser,
        conversationId: scopedChat,
      }: {
        tenantId: string;
        userId: string;
        conversationId: string;
      }) =>
        scopeTenant === owner.tenantId && scopeUser === userId
          ? outbox.find({ conversationId: scopedChat }).toArray()
          : [],
    };
    const authority = createWhatsAppWorkSessionAuthorities({
      identity: whatsappCapabilityModuleIdentity,
      authorizePublication: authorize,
      authorizeGroup: authorize,
      async resolveEvidence(input) {
        const proof = await resolveWhatsAppWorkSessionCapabilityEvidence({
          ...input,
          outbox: reader,
        });
        return proof ? { eventType: proof.event.eventType, status: proof.event.status } : undefined;
      },
    });
    const nativeSend: WhatsAppCapabilityRequestServices['invoke'] = async (
      _operation,
      _input,
      invocation,
    ) => {
      if (!invocation.beforeExternalDispatch || !invocation.workSession)
        throw new Error('The host did not bind the synthetic provider call to WorkSession');
      await invocation.beforeExternalDispatch();
      await outbox.insertOne({
        eventId: 'synthetic-provider-accepted',
        actionId: 'synthetic-action',
        instructionId: 'synthetic-instruction',
        instructionMessageId: 'synthetic-instruction',
        sourceKind: 'message',
        contentOrigin: 'persisted_user_message',
        sourceReference: 'synthetic-instruction',
        actor: 'ai',
        actorId: agentId,
        attempt: 1,
        eventType: 'action_completed',
        status: 'completed',
        conversationId,
        toolName,
        relatedObject: { type: 'agent_run', id: `${runId}:${runEpoch}` },
        createdAt: new Date().toISOString(),
        executionEvidence: workSessionExecutionEvidence(
          'synthetic provider acceptance',
          invocation.workSession,
        ),
      });
      return { status: 'sent' };
    };
    const nativeTool = tool(
      async () => {
        throw new Error('Unexpected legacy send');
      },
      {
        name: toolName,
        description: 'Synthetic WhatsApp send tool',
        schema: whatsappActionInputs.send,
      },
    );
    await tenantStorage.run({ tenantId, userId, nativeDataScope }, async () => {
      const execution = await createAgentChatCapabilityExecution({
        enabled: true,
        whatsAppSendPilotTenantId: tenantId,
        request,
        runtime,
        runId,
        conversationId,
        agents: [{ id: agentId, tools: [nativeTool] }],
        responseLocals: {
          leafWhatsAppCapabilityMaxResultChars: 1000,
          leafWhatsAppCapabilityRequestServices: {
            identity: whatsappCapabilityModuleIdentity,
            ...authority,
            createServices: (maxResultChars) => ({
              maxResultChars,
              authorizePublication: authorize,
              authorizeGroup: authorize,
              invoke: nativeSend,
              withDispatchContext: authority.withDispatchContext,
              readEvidence: (input) =>
                readWhatsAppWorkSessionEvidence({ ...input, outbox: reader }),
            }),
          },
        },
      });
      if (!execution) throw new Error('Expected an authenticated WhatsApp WorkSession');
      const handler = createToolExecuteHandler({
        capabilityHubExecutionEnabled: true,
        whatsAppSendRequired: true,
        capabilityExecution: execution,
        loadTools: async () => ({ loadedTools: [nativeTool] }),
      });
      const args = {
        groupId: '764',
        accountId: '12345678-1234-4234-a234-123456789012',
        chatId: '123@s.whatsapp.net',
        text: 'Synthetic provider acceptance',
      };
      const sdkCall = 'wa-pilot-call';
      const outcome = await new Promise<ToolExecuteResult[]>((resolve, reject) => {
        handler.handle('on_tool_execute', {
          toolCalls: [{ id: sdkCall, name: toolName, args }],
          agentId,
          configurable: {
            [TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY]: JSON.stringify([runId, runEpoch]),
          },
          resolve,
          reject,
        });
      });
      expect(outcome[0]).toMatchObject({ status: 'success' });
      const receipt = await execution.readReceipt(sdkCall, toolName);
      expect(receipt?.disposition.status).toBe('succeeded');
      expect(await outbox.countDocuments()).toBe(1);
      expect(
        await db.connection.collection('capability_work_raw_completions').countDocuments({ runId }),
      ).toBe(1);
    });
  } finally {
    await db.disconnect();
    await mongo.stop();
  }
}, 30000);

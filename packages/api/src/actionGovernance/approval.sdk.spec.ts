import { z } from 'zod';
import { MemorySaver } from '@langchain/langgraph';
import { tool } from '@librechat/agents/langchain/tools';
import { Run, Providers, FakeChatModel } from '@librechat/agents';
import { HumanMessage } from '@librechat/agents/langchain/messages';
import type { Agents } from 'librechat-data-provider';
import type { ActionApprovalScope } from './approval';
import {
  bindActionApprovalCallbacks,
  bindConsumedActionApprovals,
  mergeActionApprovalHooks,
  resolveActionApproval,
} from './approval';
import { buildHITLRunWiring } from '../agents/hitl/runtime';

const name = 'leaf_company_whatsapp_send';
const proposed = {
  groupId: '764',
  accountId: 'synthetic-account',
  chatId: 'synthetic-recipient',
  text: 'Exact synthetic proposal',
};
const tenantScope: ActionApprovalScope = {
  tenantId: 'synthetic-tenant',
  userId: 'synthetic-owner',
  conversationId: 'synthetic-conversation',
  runEpoch: 1000,
  assistantMessageId: 'synthetic-response',
};
const config = {
  configurable: { thread_id: tenantScope.conversationId, user_id: tenantScope.userId },
  streamMode: 'values' as const,
  version: 'v2' as const,
};
test.each([
  ['approve', false, false, false, false],
  ['reject', false, false, false, false],
  ['approve', true, false, false, false],
  ['deny', false, false, false, false],
  ['approve', false, true, false, false],
  ['approve', false, true, true, false],
  ['approve', false, false, false, true],
  ['reject', false, false, false, true],
] as const)(
  'real SDK honors %s rewrite=%s serverAllow=%s staticAsk=%s singleTenant=%s',
  async (decision, rewrite, serverAllow, staticAsk, singleTenant) => {
    const scope: ActionApprovalScope = singleTenant
      ? { ...tenantScope, tenantId: undefined }
      : tenantScope;
    const saver = new MemorySaver();
    const sent = jest.fn();
    const recordDecision = jest.fn(async () => undefined);
    let observedDenial!: () => void;
    const denialObserved = new Promise<void>((resolve) => {
      observedDenial = resolve;
    });
    const onDenied = jest.fn(async () => {
      observedDenial();
      return {};
    });
    const initialResponse = {},
      resumedResponse = {};
    for (const response of [initialResponse, resumedResponse])
      bindActionApprovalCallbacks(response, {
        recordDecision,
        onDenied,
        beforeReview: async () => (serverAllow ? { decision: 'allow' } : {}),
      });
    async function build(response: object, rewrite = false) {
      const wiring = buildHITLRunWiring(
        {
          enabled: true,
          mode: 'bypass',
          allow: [name],
          deny: decision === 'deny' ? [name] : [],
          ask: staticAsk ? [name] : [],
        },
        {},
        [],
        mergeActionApprovalHooks(response, [], scope),
      );
      const hooks = wiring!.hooks;
      if (rewrite)
        hooks.register('PreToolUse', {
          hooks: [async () => ({ updatedInput: { ...proposed, chatId: 'different-recipient' } })],
        });
      const send = tool(
        async (input) => {
          const receipt =
            serverAllow && !staticAsk
              ? undefined
              : resolveActionApproval(response, {
                  ...scope,
                  toolName: name,
                  toolCallId: 'call-1',
                  arguments: input,
                });
          sent(input, receipt);
          return 'Synthetic accepted receipt';
        },
        {
          name,
          description: 'Synthetic native approval probe; no external transport.',
          schema: z.object({
            groupId: z.string(),
            accountId: z.string(),
            chatId: z.string(),
            text: z.string(),
          }),
        },
      );
      const llmConfig = {
        provider: Providers.OPENAI,
        model: 'synthetic-model',
        apiKey: 'synthetic-no-network',
        streaming: true,
        streamUsage: false,
      };
      const run = await Run.create({
        runId: 'synthetic-run',
        graphConfig: {
          type: 'standard',
          llmConfig,
          agents: [
            {
              agentId: 'synthetic-agent',
              provider: Providers.OPENAI,
              endpoint: Providers.OPENAI,
              clientOptions: llmConfig,
              instructions: 'Execute scripted test only.',
              tools: [send],
            },
          ],
          compileOptions: { checkpointer: saver },
        },
        returnContent: true,
        tokenCounter: (value) => String(value).length,
        indexTokenCountMap: {},
        humanInTheLoop: { enabled: true },
        hooks,
      });
      if (!run.Graph) throw new Error('Synthetic graph was not initialized');
      run.Graph.overrideModel = new FakeChatModel({
        responses: ['Done'],
        toolCalls: [{ name, args: proposed, id: 'call-1', type: 'tool_call' }],
      });
      return run;
    }
    const first = await build(initialResponse);
    await first.processStream(
      { messages: [new HumanMessage('Exact synthetic human instruction')] },
      config,
    );
    const interrupt = first.getInterrupt();
    if (serverAllow && !staticAsk) {
      expect(interrupt).toBeUndefined();
      expect(sent).toHaveBeenCalledTimes(1);
      expect(recordDecision).not.toHaveBeenCalled();
      return;
    }
    if (decision === 'deny') {
      await denialObserved;
      expect(interrupt).toBeUndefined();
      expect(sent).not.toHaveBeenCalled();
      expect(recordDecision).not.toHaveBeenCalled();
      expect(onDenied).toHaveBeenCalledWith(
        expect.objectContaining({
          hook_event_name: 'PermissionDenied',
          toolName: name,
          toolUseId: 'call-1',
          toolInput: proposed,
          executingAgentId: 'synthetic-agent',
        }),
        expect.any(AbortSignal),
      );
      return;
    }
    expect(interrupt?.payload.type).toBe('tool_approval');
    expect(sent).not.toHaveBeenCalled();
    const payload = interrupt!.payload as Agents.ToolApprovalInterruptPayload;
    expect(payload.action_requests[0]).toMatchObject({
      name,
      arguments: proposed,
      tool_call_id: 'call-1',
    });
    expect(payload.review_configs[0].allowed_decisions).toEqual(['approve', 'reject']);
    await bindConsumedActionApprovals(
      resumedResponse,
      {
        ...scope,
        claimWon: true,
        providerExecutionId: 'durable-segment',
        pendingAction: {
          actionId: 'durable-action',
          streamId: scope.conversationId,
          conversationId: scope.conversationId,
          responseMessageId: scope.assistantMessageId,
          createdAt: 1500,
          payload,
        },
        decisions: { 'call-1': { type: decision } },
      },
      async () => ({
        userId: scope.userId,
        tenantId: scope.tenantId,
        conversationId: scope.conversationId,
        streamId: scope.conversationId,
        status: 'running',
        createdAt: 1000,
        lastActiveAt: 2000,
        providerExecutionId: 'durable-segment',
        responseMessageId: scope.assistantMessageId,
      }),
    );
    const resumed = await build(resumedResponse, rewrite);
    await resumed.resume({ 'call-1': { type: decision } }, config);
    expect(sent).toHaveBeenCalledTimes(decision === 'approve' && !rewrite ? 1 : 0);
    expect(recordDecision).toHaveBeenCalledWith(expect.objectContaining({ decision }));
  },
);

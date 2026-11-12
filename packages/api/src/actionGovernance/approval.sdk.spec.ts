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
  resolveActionApprovalForReview,
} from './approval';
import { buildHITLRunWiring } from '../agents/hitl/runtime';

const name = 'leaf_company_whatsapp_send';
const proposed = {
  groupId: '764',
  accountId: '7d3d17c4-0aaf-42ad-b090-9275eaad25ba',
  chatId: '60111111111@s.whatsapp.net',
  text: 'Exact synthetic proposal',
};
const tenantScope: ActionApprovalScope = {
  tenantId: 'synthetic-tenant',
  generationTenantId: 'synthetic-tenant',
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
  ['edit', false, false, false, false],
  ['edit', false, false, false, true],
  ['edit', false, true, true, false],
  ['edit_scope', false, false, false, false],
] as const)(
  'real SDK honors %s rewrite=%s serverAllow=%s staticAsk=%s singleTenant=%s',
  async (decision, rewrite, serverAllow, staticAsk, singleTenant) => {
    const scope: ActionApprovalScope = singleTenant
      ? { ...tenantScope, tenantId: undefined }
      : tenantScope;
    const saver = new MemorySaver();
    const sent = jest.fn();
    const resumedReviews: unknown[] = [];
    const finalText = '  Human edited final text: any words, RM 100000.  ';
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
        beforeReview: async (input) => {
          if (response === resumedResponse) {
            resumedReviews.push(input.toolInput);
            resolveActionApprovalForReview(response, {
              ...scope,
              toolCallId: input.toolUseId,
              toolName: input.toolName,
              arguments:
                serverAllow && staticAsk && decision === 'edit'
                  ? { ...input.toolInput, policyVersion: 1 }
                  : input.toolInput,
            });
          }
          if (serverAllow && staticAsk && decision === 'edit') {
            return response === initialResponse
              ? { decision: 'allow', updatedInput: { ...input.toolInput, policyVersion: 1 } }
              : { decision: 'allow', updatedInput: { ...input.toolInput, policyVersion: 1 } };
          }
          return serverAllow ? { decision: 'allow' } : {};
        },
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
            policyVersion: z.number().optional(),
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
    const expectedProposal =
      serverAllow && staticAsk && decision === 'edit'
        ? { ...proposed, policyVersion: 1 }
        : proposed;
    expect(payload.action_requests[0]).toMatchObject({
      name,
      arguments: expectedProposal,
      tool_call_id: 'call-1',
    });
    expect(payload.review_configs[0].allowed_decisions).toEqual(['approve', 'reject', 'edit']);
    const edited = decision === 'edit' || decision === 'edit_scope';
    const actualDecision = edited
      ? {
          type: 'edit' as const,
          updatedInput: {
            ...expectedProposal,
            text: finalText,
            ...(decision === 'edit_scope' ? { chatId: '60222222222@s.whatsapp.net' } : {}),
          },
        }
      : { type: decision };
    const bind = bindConsumedActionApprovals(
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
        decisions: { 'call-1': actualDecision },
      },
      async () => ({
        userId: scope.userId,
        tenantId: scope.generationTenantId,
        conversationId: scope.conversationId,
        streamId: scope.conversationId,
        status: 'running',
        createdAt: 1000,
        lastActiveAt: 2000,
        providerExecutionId: 'durable-segment',
        responseMessageId: scope.assistantMessageId,
      }),
    );
    if (decision === 'edit_scope') {
      await expect(bind).rejects.toMatchObject({ code: 'ACTION_APPROVAL_CONFLICT' });
      expect(sent).not.toHaveBeenCalled();
      expect(recordDecision).not.toHaveBeenCalled();
      return;
    }
    await bind;
    const resumed = await build(resumedResponse, rewrite);
    await resumed.resume({ 'call-1': actualDecision }, config);
    expect(sent).toHaveBeenCalledTimes((decision === 'approve' || edited) && !rewrite ? 1 : 0);
    expect(recordDecision).toHaveBeenCalledWith(
      expect.objectContaining({ decision: actualDecision.type }),
    );
    if (edited) {
      expect(sent).toHaveBeenCalledWith(
        { ...expectedProposal, text: finalText },
        expect.objectContaining({
          decision: 'edit',
          finalArguments: { ...expectedProposal, text: finalText },
        }),
      );
      expect(resumedReviews).toEqual([serverAllow && staticAsk ? proposed : expectedProposal]);
      expect(recordDecision.mock.invocationCallOrder[0]).toBeLessThan(
        sent.mock.invocationCallOrder[0],
      );
    }
  },
);

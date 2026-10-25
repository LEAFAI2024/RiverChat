import { tenantStorage } from '@librechat/data-schemas';
import type { Agents } from 'librechat-data-provider';
import type { SerializableJobData } from '../stream/interfaces/IJobStore';
import type { WhatsAppExecutionIdentity } from './execution';
import {
  bindActionApprovalCallbacks,
  bindConsumedActionApprovals,
  resolveActionApproval,
} from './approval';
import { InMemoryEventTransport } from '../stream/implementations/InMemoryEventTransport';
import { assertWhatsAppActionRunReady, markWhatsAppActionRun } from './whatsapp';
import { InMemoryJobStore } from '../stream/implementations/InMemoryJobStore';
import { GenerationJobManagerClass } from '../stream/GenerationJobManager';

// Real producer, raw store and approval CAS. No provider transport or database access.
describe('WhatsApp generation producer with separate native namespace', () => {
  let manager: GenerationJobManagerClass | undefined;
  afterEach(async () => {
    await manager?.destroy();
    manager = undefined;
  });

  it('preserves named generation ownership with absent native content through consumed approval', async () => {
    const store = new InMemoryJobStore({ ttlAfterComplete: 60_000 });
    const generation = new GenerationJobManagerClass({
      jobStore: store,
      eventTransport: new InMemoryEventTransport(),
    });
    manager = generation;
    generation.initialize();
    await tenantStorage.run(
      { tenantId: 'synthetic-business', nativeDataScope: { kind: 'absent' } },
      async () => {
        const conversationId = 'synthetic-producer-conversation';
        const userId = 'synthetic-owner';
        const responseMessageId = 'synthetic-producer-response';
        const produced = await generation.createJob(conversationId, userId, conversationId, {
          initialMetadata: { responseMessageId },
        });
        const identity: WhatsAppExecutionIdentity = {
          tenantId: 'synthetic-business',
          generationTenantId: 'synthetic-business',
          nativeTenantId: undefined,
          conversationId,
          userId,
          assistantMessageId: responseMessageId,
          runEpoch: produced.createdAt,
          toolCallId: 'synthetic-send-call',
          toolName: 'leaf_company_whatsapp_send',
          agentId: 'synthetic-agent',
        };
        // This producer-only case supplies a recording host sink; SQL/Mongo audit is tested separately.
        const hostTerminals = jest.fn(async (streamId: string, ended: SerializableJobData) => {
          expect(streamId).toBe(conversationId);
          expect(ended).toMatchObject({
            streamId: conversationId,
            userId,
            tenantId: identity.generationTenantId,
            createdAt: identity.runEpoch,
            whatsAppActionRun: true,
          });
        });
        generation.setTerminalHostActionHandler(hostTerminals);
        expect(await store.getJob(conversationId)).toMatchObject({
          tenantId: identity.generationTenantId,
          conversationId,
          responseMessageId,
          userId,
          createdAt: identity.runEpoch,
        });
        const terminal = jest.fn(async () => undefined);
        await markWhatsAppActionRun(generation, identity, terminal);
        await expect(assertWhatsAppActionRunReady(generation, identity)).resolves.toBeUndefined();
        expect(terminal).not.toHaveBeenCalled();
        for (const changed of [
          { generationTenantId: 'other-business' },
          { generationTenantId: undefined },
          { userId: 'other-owner' },
          { runEpoch: identity.runEpoch + 1 },
        ]) {
          const wrong = { ...identity, ...changed };
          await expect(markWhatsAppActionRun(generation, wrong, terminal)).rejects.toMatchObject({
            code: 'WHATSAPP_ACTION_GENERATION_MISMATCH',
          });
          await expect(assertWhatsAppActionRunReady(generation, wrong)).rejects.toMatchObject({
            code: 'WHATSAPP_ACTION_GENERATION_MISMATCH',
          });
        }
        const args = {
          groupId: '764',
          accountId: 'synthetic-number',
          chatId: '60111111111@s.whatsapp.net',
          text: 'Synthetic text, no external send.',
        };
        const pending: Agents.PendingAction = {
          actionId: 'synthetic-pending-action',
          streamId: conversationId,
          conversationId,
          responseMessageId,
          createdAt: Date.now(),
          payload: {
            type: 'tool_approval',
            action_requests: [
              { tool_call_id: identity.toolCallId, name: identity.toolName, arguments: args },
            ],
            review_configs: [
              {
                tool_call_id: identity.toolCallId,
                action_name: identity.toolName,
                allowed_decisions: ['approve', 'reject'],
              },
            ],
          },
        };
        expect(
          await generation.approvals.pause(conversationId, pending, {
            expectedCreatedAt: identity.runEpoch,
          }),
        ).toBe(true);
        const providerExecutionId = 'synthetic-resumed-provider';
        expect(
          await generation.approvals.resolve(
            conversationId,
            pending.actionId,
            {
              providerExecutionId,
            },
            identity.runEpoch,
          ),
        ).toBe(true);
        expect(
          await generation.approvals.resolve(
            conversationId,
            pending.actionId,
            {
              providerExecutionId: 'synthetic-loser',
            },
            identity.runEpoch,
          ),
        ).toBe(false);
        const response = {};
        const recordDecision = jest.fn(async () => undefined);
        bindActionApprovalCallbacks(response, { recordDecision, beforeReview: async () => ({}) });
        const scope = {
          ...identity,
          tenantId: identity.nativeTenantId,
        };
        const consumed = {
          ...scope,
          claimWon: true,
          pendingAction: pending,
          providerExecutionId,
          decisions: { [identity.toolCallId]: { type: 'approve' as const } },
        };
        const wrongResponse = {};
        const rejectedDecision = jest.fn(async () => undefined);
        bindActionApprovalCallbacks(wrongResponse, {
          recordDecision: rejectedDecision,
          beforeReview: async () => ({}),
        });
        await expect(
          bindConsumedActionApprovals(
            wrongResponse,
            {
              ...consumed,
              generationTenantId: 'other-business',
            },
            () => store.getJob(conversationId),
          ),
        ).rejects.toThrow('ACTION_APPROVAL_CLAIM_INVALID');
        expect(rejectedDecision).not.toHaveBeenCalled();
        await bindConsumedActionApprovals(response, consumed, () => store.getJob(conversationId));
        const lookup = { ...scope, arguments: args };
        const receipt = resolveActionApproval(response, lookup);
        expect(receipt.generationTenantId).toBe('synthetic-business');
        expect(receipt.tenantId).toBeUndefined();
        expect(receipt.claimReference).toBe(providerExecutionId);
        expect(recordDecision).toHaveBeenCalledTimes(1);
        expect(recordDecision).toHaveBeenCalledWith(receipt);
        expect(() =>
          resolveActionApproval(response, {
            ...lookup,
            generationTenantId: 'other-business',
          }),
        ).toThrow('ACTION_APPROVAL_CONFLICT');
        expect(() =>
          resolveActionApproval(response, {
            ...lookup,
            tenantId: 'other-native',
          }),
        ).toThrow('ACTION_APPROVAL_CONFLICT');
        await expect(assertWhatsAppActionRunReady(generation, identity)).resolves.toBeUndefined();
        await generation.completeJob(conversationId, undefined, identity.runEpoch);
        expect(hostTerminals).toHaveBeenCalledTimes(1);
        await expect(hostTerminals.mock.results[0].value).resolves.toBeUndefined();
      },
    );
  });
});

import { isDeepStrictEqual } from 'node:util';
import { parseSocialPolicyRecord } from '@librechat/data-schemas';
import type {
  SocialAgentPrincipalMethods,
  SocialMethods,
  SocialPolicyMethods,
} from '@librechat/data-schemas';
import type {
  DirectAgentCapabilityRequest,
  DirectAgentCapabilityResult,
} from './directAgentCapabilityAuthorization';

type SavedAgent = { id: string; tenantId: string };

/** Checks the current ownerless Agent records, OpenIM address mappings, and same-tenant deny
 * rules before Hub accepts one short-lived direct Agent send. Hub separately verifies the
 * signed execution token and exact recipient. */
export function createDirectAgentCapabilityAuthority(input: {
  tenantId: string;
  getSavedAgent: (selector: { tenantId: string; agentId: string }) => Promise<SavedAgent | null>;
  principals: Pick<SocialAgentPrincipalMethods, 'getActivePlatform'>;
  addresses: Pick<SocialMethods, 'getUniqueActiveSocialHubAddressByAddress'>;
  getSocialPolicy: SocialPolicyMethods['getSocialPolicy'];
  now?: () => Date;
}) {
  return async (
    request: Readonly<DirectAgentCapabilityRequest>,
  ): Promise<DirectAgentCapabilityResult | null> => {
    const actor = request.actor;
    const authorization = actor.agentAuthorization;
    const recipient = request.operation.recipient;
    if (
      actor.tenantId !== input.tenantId ||
      recipient.tenantId !== input.tenantId ||
      actor.principal.id !== authorization.agentId ||
      actor.address !== `agent:${authorization.agentId}` ||
      recipient.principalId !== recipient.address.slice('agent:'.length) ||
      recipient.address !== `agent:${recipient.principalId}`
    )
      return null;

    const read = async () => {
      const [sender, target, senderSaved, targetSaved, senderAddress, targetAddress, policyRaw] =
        await Promise.all([
          input.principals.getActivePlatform({
            tenantId: input.tenantId,
            agentId: actor.principal.id,
          }),
          input.principals.getActivePlatform({
            tenantId: input.tenantId,
            agentId: recipient.principalId,
          }),
          input.getSavedAgent({ tenantId: input.tenantId, agentId: actor.principal.id }),
          input.getSavedAgent({ tenantId: input.tenantId, agentId: recipient.principalId }),
          input.addresses.getUniqueActiveSocialHubAddressByAddress({
            tenantId: input.tenantId,
            hubAddress: actor.address,
          }),
          input.addresses.getUniqueActiveSocialHubAddressByAddress({
            tenantId: input.tenantId,
            hubAddress: recipient.address,
          }),
          input.getSocialPolicy(input.tenantId),
        ]);
      if (
        !sender ||
        !target ||
        !senderSaved ||
        !targetSaved ||
        sender.state !== 'active' ||
        target.state !== 'active' ||
        sender.ownerUserId !== null ||
        target.ownerUserId !== null ||
        sender.tenantId !== input.tenantId ||
        target.tenantId !== input.tenantId ||
        sender.instanceId !== authorization.agentId ||
        sender.definitionId !== authorization.definitionId ||
        sender.revision !== authorization.agentRevision ||
        sender.principalId !== actor.principal.id ||
        sender.openIMUserId !== authorization.agentId ||
        target.principalId !== recipient.principalId ||
        target.openIMUserId !== recipient.principalId ||
        senderSaved.id !== authorization.agentId ||
        senderSaved.tenantId !== input.tenantId ||
        targetSaved.id !== recipient.principalId ||
        targetSaved.tenantId !== input.tenantId ||
        senderAddress.status !== 'found' ||
        targetAddress.status !== 'found' ||
        senderAddress.record.status !== 'active' ||
        targetAddress.record.status !== 'active' ||
        senderAddress.record.openIMUserId !== authorization.agentId ||
        targetAddress.record.openIMUserId !== recipient.principalId
      )
        return null;

      const policy =
        policyRaw === null
          ? { tenantId: input.tenantId, revision: 'default-open', rules: [] as const }
          : parseSocialPolicyRecord(policyRaw);
      if (policy.tenantId !== input.tenantId) return null;
      // Platform Agents have no organization or project affiliation. A scoped rule cannot be
      // safely evaluated for them, so fail closed until the policy names a supported scope.
      if (policy.rules.some((rule) => rule.subject !== null)) return null;
      const denied = policy.rules.some((rule) => {
        if (rule.counterparty.tenantId !== input.tenantId) return false;
        const peerId = rule.direction === 'outbound' ? recipient.principalId : actor.principal.id;
        return (
          rule.counterparty.kind === 'tenant' ||
          (rule.counterparty.kind === 'agent' && rule.counterparty.id === peerId) ||
          rule.counterparty.kind === 'organization' ||
          rule.counterparty.kind === 'project'
        );
      });
      if (denied) return null;
      return {
        senderRevision: sender.revision,
        recipientRevision: target.revision,
        policyRevision: `${policy.tenantId}:${policy.revision}`,
      };
    };

    const first = await read();
    if (!first) return null;
    const second = await read();
    if (!second || !isDeepStrictEqual(first, second)) return null;
    const checkedAt = (input.now?.() ?? new Date()).toISOString();
    return {
      decision: 'allow',
      policyRevision: first.policyRevision,
      checkedAt,
      agentAuthorization: {
        ...authorization,
        principalId: actor.principal.id,
        tenantId: actor.tenantId,
        state: 'active',
        checkedAt,
      },
    };
  };
}

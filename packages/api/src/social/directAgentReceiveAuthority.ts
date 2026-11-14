import { isDeepStrictEqual } from 'node:util';
import type { SocialAgentPrincipalMethods, SocialMethods } from '@librechat/data-schemas';
import type { AgentReceiveBinding } from './agentReceiveAuthorization';
import type { AgentReceiveSource } from './agentReceiveSourceSchema';

type DirectBinding = Extract<AgentReceiveBinding, { mode: 'direct' }>;

/** Revalidates a Hub direct-A2A receive selector against the current Agent registry, OpenIM
 * address mapping, receiver workload, and explicit same-tenant peer policy. This proves no
 * permission beyond this one message fetch. */
export function createDirectAgentReceiveAuthority(input: {
  getPrincipal: SocialAgentPrincipalMethods['getActiveByPrincipal'];
  /** Reads the current saved Agent record, not the separate Social principal mapping. */
  getSavedAgent: (selector: {
    tenantId: string;
    agentId: string;
  }) => Promise<{ id: string; tenantId: string } | null>;
  getAddressByName: SocialMethods['getUniqueActiveSocialHubAddressByAddress'];
  getAddressByOpenIM: SocialMethods['getUniqueActiveSocialHubAddress'];
  authorizeWorkload: (binding: DirectBinding) => Promise<boolean>;
  authorizePeer: (source: AgentReceiveSource) => Promise<boolean>;
}) {
  return async (
    selector: DirectBinding,
    source: AgentReceiveSource,
  ): Promise<DirectBinding | null> => {
    const sender = source.messageAuthorization.sender;
    const senderAuthorization = sender.agentAuthorization;
    const recipient = source.recipientBinding;
    if (
      sender.principalType !== 'agent' ||
      sender.ownerUserId !== null ||
      sender.subject !== sender.principalId ||
      sender.projectScope !== 'unscoped' ||
      sender.projectId !== null ||
      sender.organizationScope !== 'unscoped' ||
      sender.organizationId !== null ||
      !senderAuthorization ||
      !('mode' in senderAuthorization) ||
      senderAuthorization.scope !== 'send' ||
      senderAuthorization.projectScope !== 'unscoped' ||
      senderAuthorization.projectId !== null ||
      recipient.principalType !== 'agent' ||
      recipient.ownerUserId !== null ||
      recipient.projectScope !== 'unscoped' ||
      recipient.projectId !== null ||
      recipient.organizationScope !== 'unscoped' ||
      recipient.organizationId !== null ||
      sender.tenantId !== selector.tenantId ||
      recipient.tenantId !== selector.tenantId ||
      recipient.messageId !== selector.messageId ||
      recipient.address !== selector.recipient ||
      recipient.principalId !== selector.principalId ||
      source.messageId !== selector.messageId ||
      !isDeepStrictEqual(source.recipientBinding, {
        messageId: selector.messageId,
        tenantId: selector.tenantId,
        address: selector.recipient,
        principalId: selector.principalId,
        principalType: 'agent',
        ownerUserId: null,
        projectId: null,
        projectScope: 'unscoped',
        organizationId: null,
        organizationScope: 'unscoped',
      })
    )
      return null;

    const [
      senderPrincipal,
      recipientPrincipal,
      senderAgent,
      recipientAgent,
      senderAddress,
      recipientAddress,
      workloadAllowed,
      peerAllowed,
    ] = await Promise.all([
      input.getPrincipal({ tenantId: sender.tenantId, principalId: sender.principalId }),
      input.getPrincipal({ tenantId: recipient.tenantId, principalId: recipient.principalId }),
      input.getSavedAgent({ tenantId: sender.tenantId, agentId: senderAuthorization.agentId }),
      input.getSavedAgent({ tenantId: recipient.tenantId, agentId: selector.agentInstanceId }),
      input.getAddressByName({ tenantId: sender.tenantId, hubAddress: sender.address }),
      input.getAddressByName({ tenantId: recipient.tenantId, hubAddress: recipient.address }),
      input.authorizeWorkload(selector),
      input.authorizePeer(source),
    ]);
    if (!senderPrincipal || !recipientPrincipal) return null;
    const [senderReverse, recipientReverse] = await Promise.all([
      input.getAddressByOpenIM({
        tenantId: sender.tenantId,
        openIMUserId: senderPrincipal.openIMUserId,
      }),
      input.getAddressByOpenIM({
        tenantId: recipient.tenantId,
        openIMUserId: recipientPrincipal.openIMUserId,
      }),
    ]);
    const validPrincipal = (
      value: typeof senderPrincipal,
      expected: {
        tenantId: string;
        principalId: string;
        instanceId: string;
        definitionId: string;
        revision: number;
      },
    ) =>
      value?.state === 'active' &&
      value.ownerUserId === null &&
      value.tenantId === expected.tenantId &&
      value.principalId === expected.principalId &&
      value.instanceId === expected.instanceId &&
      value.definitionId === expected.definitionId &&
      value.revision === expected.revision;
    const directExpectedSender = {
      tenantId: sender.tenantId,
      principalId: sender.principalId,
      instanceId: senderAuthorization.agentId,
      definitionId: senderAuthorization.definitionId,
      revision: senderAuthorization.agentRevision,
    };
    const directExpectedRecipient = {
      tenantId: selector.tenantId,
      principalId: selector.principalId,
      instanceId: selector.agentInstanceId,
      definitionId: selector.agentDefinitionId,
      revision: selector.socialAgentRevision,
    };
    const hasAddress = (
      named: typeof senderAddress,
      reverse: typeof senderReverse,
      tenantId: string,
      address: string,
      openIMUserId: string,
    ) =>
      named.status === 'found' &&
      reverse.status === 'found' &&
      named.record.status === 'active' &&
      reverse.record.status === 'active' &&
      named.record.tenantId === tenantId &&
      reverse.record.tenantId === tenantId &&
      named.record.hubAddress === address &&
      reverse.record.hubAddress === address &&
      named.record.openIMUserId === openIMUserId &&
      reverse.record.openIMUserId === openIMUserId;

    const derived: DirectBinding = {
      ...selector,
      agentDefinitionId: recipientPrincipal.definitionId,
      agentInstanceId: recipientPrincipal.instanceId,
      socialAgentRevision: recipientPrincipal.revision,
    };
    if (
      !validPrincipal(senderPrincipal, directExpectedSender) ||
      !validPrincipal(recipientPrincipal, directExpectedRecipient) ||
      senderAgent?.id !== senderAuthorization.agentId ||
      senderAgent.tenantId !== sender.tenantId ||
      recipientAgent?.id !== selector.agentInstanceId ||
      recipientAgent.tenantId !== selector.tenantId ||
      !hasAddress(
        senderAddress,
        senderReverse,
        sender.tenantId,
        sender.address,
        senderPrincipal.openIMUserId,
      ) ||
      !hasAddress(
        recipientAddress,
        recipientReverse,
        recipient.tenantId,
        recipient.address,
        recipientPrincipal.openIMUserId,
      ) ||
      workloadAllowed !== true ||
      peerAllowed !== true ||
      !isDeepStrictEqual(derived, selector)
    )
      return null;
    return derived;
  };
}

import jwt from 'jsonwebtoken';
import { randomUUID } from 'node:crypto';
import type { HubV2Message, HubV2Pointer, HubV2Recipient } from './v2';
import type { AgentReceiveSource } from './agentReceiveSourceSchema';
import { fetchHubV2Message, fetchHubV2MessageById, parseHubV2Pointer } from './v2';
import { createAgentReceiveSourceClient } from './agentReceiveSourceClient';
import { agentReceiveSourceSchema } from './agentReceiveSourceSchema';
import { createDirectAgentReceiveIssuer } from './agentReceiveIssuer';
import { getHubOidcKey } from './oidc';

const ISSUER = 'urn:leaf:riverchat-social';
const RECEIVE_SOURCE_AUDIENCE = 'hub-reply-authority';
const RECEIVE_SOURCE_SUBJECT = 'riverchat-social-authority';
const RECEIVE_AUDIENCE = 'leaf-messenger-hub-agent-receive';
const OIDC_AUDIENCE = 'leaf-messenger-hub';
const RECEIPT_AUDIENCE = 'leaf-messenger-hub-receipt';

type Fetch = (url: URL, init: RequestInit) => Promise<Response>;
type DirectBinding = {
  agentDefinitionId: string;
  agentInstanceId: string;
  messageId: string;
  mode: 'direct';
  organizationId: null;
  organizationScope: 'unscoped';
  ownerUserId: null;
  principalId: string;
  principalType: 'agent';
  projectId: null;
  projectScope: 'unscoped';
  recipient: string;
  socialAgentRevision: number;
  tenantId: string;
  workloadId: string;
};

const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

/** Reads Hub's canonical direct Agent message only after the current RiverChat authority
 * revalidates the Hub source and the recipient's current Agent/address mapping. */
export function createHubDirectAgentMessageFetcher(input: {
  baseUrl: string;
  timeoutMs: number;
  env: NodeJS.ProcessEnv;
  tenantId: string;
  workloadId: string;
  fetch?: Fetch;
  resolveBinding: (agentId: string, source: AgentReceiveSource) => Promise<DirectBinding | null>;
  authorize: (binding: DirectBinding, source: AgentReceiveSource) => Promise<DirectBinding | null>;
  onVerifiedSource?: (source: AgentReceiveSource) => void;
}) {
  const fetchImpl = input.fetch ?? fetch;
  const key = getHubOidcKey(input.env);
  if (
    !key ||
    !input.tenantId ||
    !input.workloadId ||
    input.workloadId.trim() !== input.workloadId ||
    !Number.isSafeInteger(input.timeoutMs) ||
    input.timeoutMs < 100 ||
    input.timeoutMs > 30_000
  )
    throw new Error('HUB_DIRECT_AGENT_RECEIVE_UNAVAILABLE');

  const issueSourceToken = (messageId: string) => {
    const iat = Math.floor(Date.now() / 1000);
    return jwt.sign(
      {
        iat,
        message_id: messageId,
        token_use: 'hub_reply_authority',
        scope: 'hub.message.agent_receive_source',
      },
      key.privateKey,
      {
        algorithm: 'RS256',
        issuer: ISSUER,
        audience: RECEIVE_SOURCE_AUDIENCE,
        subject: RECEIVE_SOURCE_SUBJECT,
        keyid: key.keyId,
        jwtid: randomUUID(),
        expiresIn: 60,
      },
    );
  };
  const lookupSource = createAgentReceiveSourceClient({
    baseUrl: input.baseUrl,
    timeoutMs: input.timeoutMs,
    issueToken: async (messageId) => issueSourceToken(messageId),
    fetch: fetchImpl,
  });

  return async (agentId: string, rawPointer: unknown): Promise<HubV2Message> => {
    const pointer = typeof rawPointer === 'string' ? null : parseHubV2Pointer(rawPointer);
    const messageId = pointer?.hubMessageId ?? rawPointer;
    if (
      !agentId ||
      agentId.trim() !== agentId ||
      typeof messageId !== 'string' ||
      messageId.trim() !== messageId ||
      (pointer != null &&
        (pointer.recipientTenantId !== input.tenantId ||
          pointer.recipientPrincipalId !== agentId ||
          pointer.recipientProjectId !== null ||
          pointer.recipientProjectScope !== 'unscoped'))
    )
      throw new Error('HUB_DIRECT_AGENT_RECEIVE_UNAUTHORIZED');

    const load = async (requestedMessageId: string) => {
      const source = agentReceiveSourceSchema.parse(await lookupSource(requestedMessageId));
      if (
        source.messageId !== requestedMessageId ||
        source.recipientBinding.tenantId !== input.tenantId ||
        source.recipientBinding.principalId !== agentId ||
        source.recipientBinding.principalType !== 'agent' ||
        source.recipientBinding.ownerUserId !== null ||
        source.recipientBinding.address !== `agent:${agentId}` ||
        source.recipientBinding.projectId !== null ||
        source.recipientBinding.projectScope !== 'unscoped' ||
        source.recipientBinding.organizationId !== null ||
        source.recipientBinding.organizationScope !== 'unscoped'
      )
        throw new Error('HUB_DIRECT_AGENT_RECEIVE_UNAUTHORIZED');
      const binding = await input.resolveBinding(agentId, source);
      if (
        !binding ||
        binding.messageId !== requestedMessageId ||
        binding.tenantId !== input.tenantId ||
        binding.principalId !== agentId ||
        binding.recipient !== source.recipientBinding.address ||
        binding.workloadId !== input.workloadId ||
        binding.ownerUserId !== null ||
        binding.projectId !== null ||
        binding.projectScope !== 'unscoped' ||
        binding.organizationId !== null ||
        binding.organizationScope !== 'unscoped'
      )
        throw new Error('HUB_DIRECT_AGENT_RECEIVE_UNAUTHORIZED');
      const current = await input.authorize(binding, source);
      if (!current || !same(current, binding))
        throw new Error('HUB_DIRECT_AGENT_RECEIVE_UNAUTHORIZED');
      return { source, binding };
    };

    const issueReceiveToken = createDirectAgentReceiveIssuer<DirectBinding>({
      issuer: ISSUER,
      audience: RECEIVE_AUDIENCE,
      ordinaryAudience: OIDC_AUDIENCE,
      receiptAudience: RECEIPT_AUDIENCE,
      privateKey: input.env.SOCIAL_HUB_OIDC_PRIVATE_KEY!.replace(/\\n/g, '\n'),
      keyId: key.keyId,
      ttlSeconds: 45,
      authorizeWorkload: async (binding) =>
        binding.workloadId === input.workloadId && binding.tenantId === input.tenantId,
      loadAuthorizedEvidence: async (binding, messageId) => {
        if (binding.messageId !== messageId) return null;
        const current = await load(messageId);
        if (!same(current.binding, binding)) return null;
        return {
          messageId,
          recipient: {
            tenantId: input.tenantId,
            address: current.binding.recipient,
            principalId: current.binding.principalId,
            principalType: 'agent',
            ownerId: null,
            projectId: null,
            projectScope: 'unscoped',
            organizationId: null,
            organizationScope: 'unscoped',
          } satisfies HubV2Recipient,
          agentInstanceId: current.binding.agentInstanceId,
          agentDefinitionId: current.binding.agentDefinitionId,
          socialAgentRevision: current.binding.socialAgentRevision,
          workloadId: input.workloadId,
          roomAssociated: false as const,
        };
      },
    });
    const { binding, source } = await load(messageId);
    const bearerToken = await issueReceiveToken(binding, messageId);
    const recipient: HubV2Recipient = {
      tenantId: input.tenantId,
      address: binding.recipient,
      principalId: binding.principalId,
      principalType: 'agent',
      ownerId: null,
      projectId: null,
      projectScope: 'unscoped',
      organizationId: null,
      organizationScope: 'unscoped',
    };
    const message =
      pointer == null
        ? await fetchHubV2MessageById({
            baseUrl: input.baseUrl,
            messageId,
            recipient,
            bearerToken,
            timeoutMs: input.timeoutMs,
            fetch: fetchImpl,
          })
        : await fetchHubV2Message({
            baseUrl: input.baseUrl,
            pointer: pointer as HubV2Pointer,
            recipient,
            bearerToken,
            timeoutMs: input.timeoutMs,
            fetch: fetchImpl,
          });
    const sender = source.messageAuthorization.sender;
    if (
      message.sender !== sender.address ||
      message.senderTenantId !== sender.tenantId ||
      message.senderPrincipalId !== sender.principalId ||
      message.senderPrincipalType !== sender.principalType ||
      message.senderOwnerId !== sender.ownerUserId ||
      message.senderProjectId !== sender.projectId ||
      message.senderProjectScope !== sender.projectScope ||
      message.senderOrganizationId !== sender.organizationId ||
      message.senderOrganizationScope !== sender.organizationScope
    )
      throw new Error('HUB_DIRECT_AGENT_RECEIVE_UNAUTHORIZED');
    input.onVerifiedSource?.(source);
    return message;
  };
}

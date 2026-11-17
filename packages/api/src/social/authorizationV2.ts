import type { VerifiedSocialPrincipal } from './recipient';

export type HubV2AuthorizationRequest = {
  action: 'message.create' | 'message.fetch' | 'message.dispatch' | 'message.replies.fetch';
  subject: string;
  sessionRefHash: string | null;
  tenantId: string;
  hubAddress: string;
  targetAddress: string;
  projectId: string | null;
  senderPrincipalId: string;
  senderPrincipalType: 'person' | 'agent';
  senderOwnerId: string | null;
  senderOrganizationId: string | null;
  senderOrganizationScope: 'organization' | 'individual' | 'unscoped';
  senderProjectScope?: 'project' | 'individual' | 'unscoped';
  recipientTenantId: string;
  recipientPrincipalId: string;
  recipientProjectId: string | null;
  recipientProjectScope?: 'project' | 'individual' | 'unscoped';
  messageId?: string;
  messageSender?: HubMessageSenderSelector;
  roomId?: string;
  roomAssociation?: HubRoomAssociation;
  replyTo?: HubReplyTo;
  senderAgentAuthorization?: HubAgentAuthorization;
  messageSenderAgentAuthorization?: HubAgentAuthorization;
};

/** Hub canonical selectors are hints until an independent current-authority check verifies them. */
export type HubReplyTo = {
  messageId: string;
  senderBinding: HubMessageSenderSelector;
  recipientBinding: HubMessageSenderSelector;
};
export type HubAgentAuthorization =
  | {
      agentId: string;
      definitionId: string;
      delegationId: string;
      agentRevision: number;
      delegateUserId: string;
      scope: 'send' | 'receive';
      projectScope: 'project' | 'individual' | 'unscoped';
      projectId: string | null;
    }
  | {
      mode: 'direct';
      agentId: string;
      definitionId: string;
      agentRevision: number;
      executionId: string;
      scope: 'send';
      projectScope: 'unscoped';
      projectId: null;
    };

export type HubRoomAssociation = {
  schemaVersion: 1;
  source: 'riverchat_social_room';
  tenantId: string;
  roomId: string;
  scopeKind: 'standalone' | 'project' | 'leaf_group';
  scopeRevision: number;
  openIMGroupId: string;
};

/** Selector from the Hub's stored message; it is not proof of the sender binding. */
export type HubMessageSenderSelector = {
  tenantId: string;
  address: string;
  principalId: string;
  principalType: 'person' | 'agent';
  ownerId: string | null;
  organizationId: string | null;
  organizationScope: 'organization' | 'individual' | 'unscoped';
  projectId: string | null;
  projectScope: 'project' | 'individual' | 'unscoped';
};

/**
 * The checker must bind subject/session to the actor, verify delegation, and authorize both
 * bindings. For dispatch it must resolve each OpenIM ID from the same authoritative identity
 * source as its respective binding; the HTTP handler cannot independently verify that mapping.
 */
export type CheckHubV2Authorization = (request: HubV2AuthorizationRequest) => Promise<{
  senderBinding: VerifiedSocialPrincipal;
  recipientBinding: VerifiedSocialPrincipal;
  policyVersion: string;
  senderOpenIMUserId?: string;
  recipientOpenIMUserId?: string;
  messageSenderBinding?: VerifiedSocialPrincipal;
  roomAssociation?: HubRoomAssociation;
  replyToBinding?: HubReplyTo;
} | null>;

const v2Keys = [
  'senderPrincipalId',
  'senderPrincipalType',
  'senderOwnerId',
  'senderOrganizationId',
  'senderOrganizationScope',
  'senderProjectScope',
  'recipientTenantId',
  'recipientPrincipalId',
  'recipientProjectId',
  'recipientProjectScope',
  'messageSender',
  'roomId',
  'roomAssociation',
  'replyTo',
  'senderAgentAuthorization',
  'messageSenderAgentAuthorization',
];
const present = (value: unknown, max = 255): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max && value.trim() === value;

export function validHubRoomAssociation(value: unknown): value is HubRoomAssociation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const keys = [
    'schemaVersion',
    'source',
    'tenantId',
    'roomId',
    'scopeKind',
    'scopeRevision',
    'openIMGroupId',
  ];
  return (
    Object.keys(record).length === keys.length &&
    keys.every((key) => Object.prototype.hasOwnProperty.call(record, key)) &&
    record.schemaVersion === 1 &&
    record.source === 'riverchat_social_room' &&
    present(record.tenantId) &&
    present(record.roomId) &&
    typeof record.scopeKind === 'string' &&
    ['standalone', 'project', 'leaf_group'].includes(record.scopeKind) &&
    Number.isSafeInteger(record.scopeRevision) &&
    (record.scopeRevision as number) > 0 &&
    present(record.openIMGroupId)
  );
}

function validMessageSender(
  value: unknown,
  authorization?: unknown,
): value is HubMessageSenderSelector {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const input = value as Record<string, unknown>;
  const keys = [
    'tenantId',
    'address',
    'principalId',
    'principalType',
    'ownerId',
    'organizationId',
    'organizationScope',
    'projectId',
    'projectScope',
  ];
  if (
    Object.keys(input).length !== keys.length ||
    keys.some((key) => !Object.prototype.hasOwnProperty.call(input, key))
  )
    return false;
  return (
    present(input.tenantId) &&
    present(input.address, 1024) &&
    present(input.principalId) &&
    ((input.principalType === 'person' && input.ownerId === null) ||
      (input.principalType === 'agent' &&
        (present(input.ownerId) ||
          (input.ownerId === null &&
            validAgentAuthorization(authorization) &&
            'mode' in authorization)))) &&
    ((input.organizationScope === 'organization' && present(input.organizationId)) ||
      ((input.organizationScope === 'individual' || input.organizationScope === 'unscoped') &&
        input.organizationId === null)) &&
    ((input.projectScope === 'project' && present(input.projectId)) ||
      ((input.projectScope === 'individual' || input.projectScope === 'unscoped') &&
        input.projectId === null))
  );
}

function validAgentAuthorization(value: unknown): value is HubAgentAuthorization {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  const directKeys = [
    'mode',
    'agentId',
    'definitionId',
    'agentRevision',
    'executionId',
    'scope',
    'projectScope',
    'projectId',
  ];
  if (
    item.mode === 'direct' &&
    Object.keys(item).length === directKeys.length &&
    directKeys.every((key) => Object.prototype.hasOwnProperty.call(item, key))
  ) {
    return (
      [item.agentId, item.definitionId, item.executionId].every((v) => present(v)) &&
      Number.isSafeInteger(item.agentRevision) &&
      (item.agentRevision as number) > 0 &&
      item.scope === 'send' &&
      item.projectScope === 'unscoped' &&
      item.projectId === null
    );
  }
  const keys = [
    'agentId',
    'definitionId',
    'delegationId',
    'agentRevision',
    'delegateUserId',
    'scope',
    'projectScope',
    'projectId',
  ];
  return (
    Object.keys(item).length === keys.length &&
    keys.every((key) => Object.prototype.hasOwnProperty.call(item, key)) &&
    [item.agentId, item.definitionId, item.delegationId, item.delegateUserId].every((v) =>
      present(v),
    ) &&
    Number.isSafeInteger(item.agentRevision) &&
    (item.agentRevision as number) > 0 &&
    (item.scope === 'send' || item.scope === 'receive') &&
    (item.projectScope === 'project'
      ? present(item.projectId)
      : (item.projectScope === 'individual' || item.projectScope === 'unscoped') &&
        item.projectId === null)
  );
}

function validReplyTo(value: unknown): value is HubReplyTo {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return (
    Object.keys(item).length === 3 &&
    present(item.messageId, 128) &&
    validMessageSender(item.senderBinding) &&
    validMessageSender(item.recipientBinding)
  );
}

export function hasHubV2Fields(body: unknown): boolean {
  return (
    !!body &&
    typeof body === 'object' &&
    v2Keys.some((key) => Object.prototype.hasOwnProperty.call(body, key))
  );
}

export function parseHubV2Request(body: unknown): HubV2AuthorizationRequest | undefined {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return undefined;
  const input = body as Record<string, unknown>;
  const allowed = new Set([
    'action',
    'subject',
    'sessionRefHash',
    'tenantId',
    'hubAddress',
    'targetAddress',
    'projectId',
    'messageId',
    ...v2Keys,
  ]);
  if (Object.keys(input).some((key) => !allowed.has(key))) return undefined;
  const validPrincipal =
    (input.senderPrincipalType === 'person' && input.senderOwnerId === null) ||
    (input.senderPrincipalType === 'agent' &&
      (present(input.senderOwnerId) ||
        (input.senderOwnerId === null &&
          validAgentAuthorization(input.senderAgentAuthorization) &&
          'mode' in input.senderAgentAuthorization)));
  const validOrganization =
    (input.senderOrganizationScope === 'organization' && present(input.senderOrganizationId)) ||
    ((input.senderOrganizationScope === 'individual' ||
      input.senderOrganizationScope === 'unscoped') &&
      input.senderOrganizationId === null);
  const validRecipientProject =
    input.recipientProjectId === null || present(input.recipientProjectId);
  const validSenderScope =
    input.senderProjectScope === undefined ||
    (input.senderProjectScope === 'project' && present(input.projectId)) ||
    ((input.senderProjectScope === 'individual' || input.senderProjectScope === 'unscoped') &&
      input.projectId === null);
  const validRecipientScope =
    input.recipientProjectScope === undefined ||
    (input.recipientProjectScope === 'project' && present(input.recipientProjectId)) ||
    ((input.recipientProjectScope === 'individual' || input.recipientProjectScope === 'unscoped') &&
      input.recipientProjectId === null);
  if (
    (input.action !== 'message.create' &&
      input.action !== 'message.fetch' &&
      input.action !== 'message.dispatch' &&
      input.action !== 'message.replies.fetch') ||
    !present(input.subject) ||
    (!(present(input.sessionRefHash, 64) && /^[a-f0-9]{64}$/.test(input.sessionRefHash)) &&
      !(
        input.sessionRefHash === null &&
        input.senderPrincipalType === 'agent' &&
        validAgentAuthorization(input.senderAgentAuthorization) &&
        'mode' in input.senderAgentAuthorization
      )) ||
    !present(input.tenantId) ||
    !present(input.hubAddress, 1024) ||
    !present(input.targetAddress, 1024) ||
    !(input.projectId === null || present(input.projectId)) ||
    ((input.action === 'message.create' || input.action === 'message.dispatch') &&
      input.projectId === null &&
      input.senderProjectScope !== 'individual' &&
      input.senderProjectScope !== 'unscoped') ||
    ((input.action === 'message.dispatch' || input.action === 'message.replies.fetch') &&
      !present(input.messageId)) ||
    (input.action === 'message.fetch' &&
      (!present(input.messageId) ||
        input.targetAddress !== input.hubAddress ||
        !validMessageSender(input.messageSender))) ||
    (input.action !== 'message.fetch' && input.messageSender !== undefined) ||
    (input.replyTo !== undefined &&
      (input.action !== 'message.create' || !validReplyTo(input.replyTo))) ||
    (input.senderAgentAuthorization !== undefined &&
      (input.senderPrincipalType !== 'agent' ||
        !validAgentAuthorization(input.senderAgentAuthorization) ||
        ('mode' in input.senderAgentAuthorization
          ? input.senderAgentAuthorization.agentId !== input.senderPrincipalId ||
            input.senderAgentAuthorization.agentId !== input.subject ||
            input.sessionRefHash !== null
          : input.senderAgentAuthorization.delegateUserId !== input.subject))) ||
    (input.messageSenderAgentAuthorization !== undefined &&
      (input.action !== 'message.fetch' ||
        !validMessageSender(input.messageSender, input.messageSenderAgentAuthorization) ||
        input.messageSender.principalType !== 'agent' ||
        !validAgentAuthorization(input.messageSenderAgentAuthorization) ||
        ('mode' in input.messageSenderAgentAuthorization &&
          (input.messageSenderAgentAuthorization.agentId !== input.messageSender.principalId ||
            input.messageSender.ownerId !== null)))) ||
    (input.roomId !== undefined && (input.action !== 'message.create' || !present(input.roomId))) ||
    (input.roomAssociation !== undefined &&
      (input.action === 'message.create' || !validHubRoomAssociation(input.roomAssociation))) ||
    (input.messageId !== undefined && !present(input.messageId)) ||
    !present(input.senderPrincipalId) ||
    !validPrincipal ||
    (input.senderPrincipalType === 'person' && input.senderPrincipalId !== input.subject) ||
    !validOrganization ||
    !validSenderScope ||
    !present(input.recipientTenantId) ||
    !present(input.recipientPrincipalId) ||
    !validRecipientProject ||
    !validRecipientScope
  )
    return undefined;
  return input as HubV2AuthorizationRequest;
}

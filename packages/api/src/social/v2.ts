export type HubProjectScope = 'project' | 'individual' | 'unscoped';
export type HubOrganizationScope = 'organization' | 'individual' | 'unscoped';
export type HubPrincipalType = 'person' | 'agent';

export type HubV2Pointer = {
  schemaVersion: 2;
  hubConversationId: string;
  hubMessageId: string;
  senderTenantId: string;
  recipientTenantId: string;
  senderProjectId: string | null;
  senderProjectScope: HubProjectScope;
  recipientProjectId: string | null;
  recipientProjectScope: HubProjectScope;
  senderPrincipalId: string;
  recipientPrincipalId: string;
};

/** A host must derive this scope and its bearer token from its own authenticated authority. */
export type HubV2Recipient = {
  tenantId: string;
  address: string;
  principalId: string;
  principalType: HubPrincipalType;
  ownerId: string | null;
  projectId: string | null;
  projectScope: HubProjectScope;
  organizationId: string | null;
  organizationScope: HubOrganizationScope;
};

export type HubV2Message = {
  schemaVersion: 2;
  id: string;
  topicId: string;
  sender: string;
  recipient: string;
  senderTenantId: string;
  recipientTenantId: string;
  senderProjectId: string | null;
  senderProjectScope: HubProjectScope;
  recipientProjectId: string | null;
  recipientProjectScope: HubProjectScope;
  senderPrincipalId: string;
  senderPrincipalType: HubPrincipalType;
  senderOwnerId: string | null;
  senderOrganizationId: string | null;
  senderOrganizationScope: HubOrganizationScope;
  recipientPrincipalId: string;
  recipientPrincipalType: HubPrincipalType;
  recipientOwnerId: string | null;
  recipientOrganizationId: string | null;
  recipientOrganizationScope: HubOrganizationScope;
  kind: string;
  body: string;
  createdAt: string;
  status?: string;
};

const pointerKeys = [
  'hubConversationId',
  'hubMessageId',
  'recipientPrincipalId',
  'recipientProjectId',
  'recipientProjectScope',
  'recipientTenantId',
  'schemaVersion',
  'senderPrincipalId',
  'senderProjectId',
  'senderProjectScope',
  'senderTenantId',
]
  .sort()
  .join(',');

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function text(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function scope(id: unknown, kind: unknown): boolean {
  return kind === 'project'
    ? text(id)
    : (kind === 'individual' || kind === 'unscoped') && id === null;
}

function organization(id: unknown, kind: unknown): boolean {
  return kind === 'organization'
    ? text(id)
    : (kind === 'individual' || kind === 'unscoped') && id === null;
}

function principal(
  id: unknown,
  type: unknown,
  ownerId: unknown,
  projectScope: unknown,
  organizationScope: unknown,
): boolean {
  return (
    text(id) &&
    ((type === 'person' && ownerId === null) ||
      (type === 'agent' &&
        (text(ownerId) ||
          (ownerId === null && projectScope === 'unscoped' && organizationScope === 'unscoped'))))
  );
}

/** The pointer is a delivery hint only; it must never grant access. */
export function parseHubV2Pointer(value: unknown): HubV2Pointer {
  const p = record(value);
  if (
    !p ||
    Object.keys(p).sort().join(',') !== pointerKeys ||
    p.schemaVersion !== 2 ||
    ![
      p.hubConversationId,
      p.hubMessageId,
      p.senderTenantId,
      p.recipientTenantId,
      p.senderPrincipalId,
      p.recipientPrincipalId,
    ].every(text) ||
    !scope(p.senderProjectId, p.senderProjectScope) ||
    !scope(p.recipientProjectId, p.recipientProjectScope)
  ) {
    throw new Error('INVALID_HUB_V2_POINTER');
  }
  return p as unknown as HubV2Pointer;
}

/** Parse the canonical Hub response and verify it matches the hint and trusted recipient. */
export function parseHubV2Message(
  value: unknown,
  p: HubV2Pointer | null,
  r: HubV2Recipient,
  expectedMessageId?: string,
): HubV2Message {
  if (p == null && !text(expectedMessageId)) {
    throw new Error('INVALID_HUB_V2_MESSAGE_ID');
  }
  const m = record(value);
  if (
    !m ||
    m.schemaVersion !== 2 ||
    ![m.id, m.topicId, m.sender, m.recipient, m.kind, m.createdAt].every(text) ||
    !['notice', 'request', 'reply', 'status_update'].includes(String(m.kind)) ||
    !text(m.body) ||
    !principal(
      m.senderPrincipalId,
      m.senderPrincipalType,
      m.senderOwnerId,
      m.senderProjectScope,
      m.senderOrganizationScope,
    ) ||
    !principal(
      m.recipientPrincipalId,
      m.recipientPrincipalType,
      m.recipientOwnerId,
      m.recipientProjectScope,
      m.recipientOrganizationScope,
    ) ||
    !organization(m.senderOrganizationId, m.senderOrganizationScope) ||
    !organization(m.recipientOrganizationId, m.recipientOrganizationScope) ||
    (p != null &&
      (m.id !== p.hubMessageId ||
        m.topicId !== p.hubConversationId ||
        m.tenantId !== p.senderTenantId ||
        m.projectId !== p.senderProjectId ||
        m.senderTenantId !== p.senderTenantId ||
        m.recipientTenantId !== p.recipientTenantId ||
        m.senderProjectId !== p.senderProjectId ||
        m.senderProjectScope !== p.senderProjectScope ||
        m.recipientProjectId !== p.recipientProjectId ||
        m.recipientProjectScope !== p.recipientProjectScope ||
        m.senderPrincipalId !== p.senderPrincipalId ||
        m.recipientPrincipalId !== p.recipientPrincipalId)) ||
    (expectedMessageId != null && m.id !== expectedMessageId) ||
    m.recipientTenantId !== r.tenantId ||
    m.recipient !== r.address ||
    m.recipientPrincipalId !== r.principalId ||
    m.recipientPrincipalType !== r.principalType ||
    m.recipientOwnerId !== r.ownerId ||
    m.recipientProjectId !== r.projectId ||
    m.recipientProjectScope !== r.projectScope ||
    m.recipientOrganizationId !== r.organizationId ||
    m.recipientOrganizationScope !== r.organizationScope
  ) {
    throw new Error('HUB_V2_MESSAGE_SCOPE_MISMATCH');
  }
  const fields: (keyof HubV2Message)[] = [
    'schemaVersion',
    'id',
    'topicId',
    'sender',
    'recipient',
    'senderTenantId',
    'recipientTenantId',
    'senderProjectId',
    'senderProjectScope',
    'recipientProjectId',
    'recipientProjectScope',
    'senderPrincipalId',
    'senderPrincipalType',
    'senderOwnerId',
    'senderOrganizationId',
    'senderOrganizationScope',
    'recipientPrincipalId',
    'recipientPrincipalType',
    'recipientOwnerId',
    'recipientOrganizationId',
    'recipientOrganizationScope',
    'kind',
    'body',
    'createdAt',
  ];
  return {
    ...Object.fromEntries(fields.map((key) => [key, m[key]])),
    ...(text(m.status) && { status: m.status }),
  } as HubV2Message;
}

/** Parse a recipient-authorized message fetch when the trusted caller has only a signed message ID. */
export function parseHubV2MessageById(
  value: unknown,
  messageId: string,
  recipient: HubV2Recipient,
): HubV2Message {
  if (!text(messageId)) throw new Error('INVALID_HUB_V2_MESSAGE_ID');
  return parseHubV2Message(value, null, recipient, messageId);
}

/** Fetch only; receipt credentials and runtime wiring are deliberately not implemented. */
export async function fetchHubV2Message(input: {
  baseUrl: string;
  pointer: unknown;
  recipient: HubV2Recipient;
  bearerToken: string;
  timeoutMs: number;
  fetch: (url: URL, init: RequestInit) => Promise<Response>;
}): Promise<HubV2Message> {
  const p = parseHubV2Pointer(input.pointer);
  const r = input.recipient;
  if (
    !r ||
    ![r.tenantId, r.address].every(text) ||
    !principal(r.principalId, r.principalType, r.ownerId, r.projectScope, r.organizationScope) ||
    !scope(r.projectId, r.projectScope) ||
    !organization(r.organizationId, r.organizationScope) ||
    p.recipientTenantId !== r.tenantId ||
    p.recipientPrincipalId !== r.principalId ||
    p.recipientProjectId !== r.projectId ||
    p.recipientProjectScope !== r.projectScope
  ) {
    throw new Error('HUB_V2_RECIPIENT_SCOPE_MISMATCH');
  }
  if (
    !text(input.bearerToken) ||
    /[\r\n]/.test(input.bearerToken) ||
    !Number.isSafeInteger(input.timeoutMs) ||
    input.timeoutMs < 1 ||
    input.timeoutMs > 2_147_483_647 ||
    p.hubMessageId === '.' ||
    p.hubMessageId === '..'
  )
    throw new Error('INVALID_HUB_V2_CONFIG');
  const base = new URL(input.baseUrl);
  if (
    !['http:', 'https:'].includes(base.protocol) ||
    base.username ||
    base.password ||
    base.pathname !== '/' ||
    base.search ||
    base.hash
  )
    throw new Error('INVALID_HUB_V2_CONFIG');
  const url = new URL(`/v2/messages/${encodeURIComponent(p.hubMessageId)}`, base);
  url.searchParams.set('projectScope', r.projectScope);
  if (r.projectScope === 'project' && r.projectId !== null)
    url.searchParams.set('projectId', r.projectId);
  let response: Response;
  try {
    response = await input.fetch(url, {
      method: 'GET',
      headers: { authorization: `Bearer ${input.bearerToken}` },
      redirect: 'error',
      signal: AbortSignal.timeout(input.timeoutMs),
    });
  } catch {
    throw new Error('HUB_V2_FETCH_FAILED');
  }
  if (response.status !== 200) throw new Error('HUB_V2_FETCH_FAILED');
  let payload: Record<string, unknown> | undefined;
  try {
    payload = record(await response.json());
  } catch {
    throw new Error('HUB_V2_INVALID_RESPONSE');
  }
  if (!payload) throw new Error('HUB_V2_INVALID_RESPONSE');
  return parseHubV2Message(payload.message, p, r);
}

/** Fetch a Hub message by its signed ID without depending on a pointer stored in a retry envelope. */
export async function fetchHubV2MessageById(input: {
  baseUrl: string;
  messageId: string;
  recipient: HubV2Recipient;
  bearerToken: string;
  timeoutMs: number;
  fetch: (url: URL, init: RequestInit) => Promise<Response>;
}): Promise<HubV2Message> {
  const { messageId, recipient: r } = input;
  if (
    !text(messageId) ||
    messageId === '.' ||
    messageId === '..' ||
    !r ||
    ![r.tenantId, r.address].every(text) ||
    !principal(r.principalId, r.principalType, r.ownerId, r.projectScope, r.organizationScope) ||
    !scope(r.projectId, r.projectScope) ||
    !organization(r.organizationId, r.organizationScope) ||
    !text(input.bearerToken) ||
    /[\r\n]/.test(input.bearerToken) ||
    !Number.isSafeInteger(input.timeoutMs) ||
    input.timeoutMs < 1 ||
    input.timeoutMs > 2_147_483_647
  )
    throw new Error('INVALID_HUB_V2_CONFIG');
  const base = new URL(input.baseUrl);
  if (
    !['http:', 'https:'].includes(base.protocol) ||
    base.username ||
    base.password ||
    base.pathname !== '/' ||
    base.search ||
    base.hash
  )
    throw new Error('INVALID_HUB_V2_CONFIG');
  const url = new URL(`/v2/messages/${encodeURIComponent(messageId)}`, base);
  url.searchParams.set('projectScope', r.projectScope);
  if (r.projectScope === 'project' && r.projectId !== null)
    url.searchParams.set('projectId', r.projectId);
  let response: Response;
  try {
    response = await input.fetch(url, {
      method: 'GET',
      headers: { authorization: `Bearer ${input.bearerToken}` },
      redirect: 'error',
      signal: AbortSignal.timeout(input.timeoutMs),
    });
  } catch {
    throw new Error('HUB_V2_FETCH_FAILED');
  }
  if (response.status !== 200) throw new Error('HUB_V2_FETCH_FAILED');
  let payload: Record<string, unknown> | undefined;
  try {
    payload = record(await response.json());
  } catch {
    throw new Error('HUB_V2_INVALID_RESPONSE');
  }
  if (!payload) throw new Error('HUB_V2_INVALID_RESPONSE');
  return parseHubV2MessageById(payload.message, messageId, r);
}

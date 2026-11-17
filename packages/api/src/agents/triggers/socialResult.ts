/** Identities here must originate from the verified, durable Social inbox binding. */
export interface SocialResultIdentity {
  tenantId: string;
  userId: string;
  deliveryKey: string;
  deliveryId: string;
  sourceId: string;
  messageId: string;
  agentId: string;
}

export interface SocialResultDependencies {
  authorizeGenerationTenant: (
    identity: SocialResultIdentity,
    tenantId: string | undefined,
  ) => Promise<boolean>;
  readAdmission: (identity: SocialResultIdentity) => Promise<{
    conversationId: string;
    streamId: string;
    generationCreatedAt?: number;
  } | null>;
  readGeneration: (streamId: string) => Promise<{
    userId: string;
    tenantId?: string;
    conversationId?: string;
    agentId?: string;
    createdAt: number;
    completedAt?: number;
    status: 'running' | 'complete' | 'error' | 'aborted' | 'requires_action';
    terminalPersistencePending?: boolean;
    responseMessageId?: string;
  } | null>;
  readMessage: (
    userId: string,
    messageId: string,
  ) => Promise<{
    user: string;
    conversationId: string;
    messageId: string;
    isCreatedByUser: boolean;
    error?: boolean;
    unfinished?: boolean;
    text?: string;
    content?: unknown[];
  } | null>;
}

export type SocialModelResult =
  | { status: 'pending' | 'unknown' | 'failed' }
  | {
      status: 'complete';
      text: string;
      responseMessageId: string;
      conversationId: string;
      completedAt?: number;
    };

/** Resolve the generation's native namespace from current server-side user authority. */
export function createSocialGenerationTenantAuthorizer(deps: {
  readPrincipal: (userId: string) => Promise<{ id: string; tenantId?: string } | null>;
  resolveScope: (
    userId: string,
    tenantId?: string,
  ) => Promise<{ kind: 'absent' } | { kind: 'tenant'; tenantId: string }>;
}) {
  return async (
    identity: SocialResultIdentity,
    generationTenantId: string | undefined,
  ): Promise<boolean> => {
    const principal = await deps.readPrincipal(identity.userId);
    if (!principal || principal.id !== identity.userId) return false;
    const scope = await deps.resolveScope(identity.userId, principal.tenantId);
    return scope.kind === 'absent'
      ? generationTenantId === undefined
      : generationTenantId === scope.tenantId;
  };
}

/** Adapt the actual generation facade without treating job admission as completion. */
export function createSocialGenerationReader(
  getJob: (streamId: string) => Promise<
    | {
        status: 'running' | 'complete' | 'error' | 'aborted' | 'requires_action';
        createdAt: number;
        completedAt?: number;
        metadata: {
          userId: string;
          tenantId?: string;
          conversationId?: string;
          agent_id?: string;
          responseMessageId?: string;
          terminalPersistencePending?: boolean;
        };
      }
    | null
    | undefined
  >,
): SocialResultDependencies['readGeneration'] {
  return async (streamId) => {
    const job = await getJob(streamId);
    if (!job) return null;
    return {
      userId: job.metadata.userId,
      tenantId: job.metadata.tenantId,
      conversationId: job.metadata.conversationId,
      agentId: job.metadata.agent_id,
      responseMessageId: job.metadata.responseMessageId,
      terminalPersistencePending: job.metadata.terminalPersistencePending,
      status: job.status,
      createdAt: job.createdAt,
      ...(job.completedAt !== undefined && { completedAt: job.completedAt }),
    };
  };
}

/** Admission and settlement are not proof of a successful, persisted model response. */
export async function readSocialModelResult(
  deps: SocialResultDependencies,
  identity: SocialResultIdentity,
): Promise<SocialModelResult> {
  if (
    !identity ||
    [
      identity.tenantId,
      identity.userId,
      identity.deliveryKey,
      identity.deliveryId,
      identity.sourceId,
      identity.messageId,
      identity.agentId,
    ].some((v) => typeof v !== 'string' || !v.trim() || v !== v.trim())
  ) {
    return { status: 'unknown' };
  }
  const admission = await deps.readAdmission(identity);
  if (
    !admission ||
    !Number.isSafeInteger(admission.generationCreatedAt) ||
    admission.generationCreatedAt! < 0
  )
    return { status: 'unknown' };
  const generation = await deps.readGeneration(admission.streamId);
  if (
    !generation ||
    generation.userId !== identity.userId ||
    generation.agentId !== identity.agentId ||
    generation.conversationId !== admission.conversationId ||
    generation.createdAt !== admission.generationCreatedAt
  )
    return { status: 'unknown' };
  if (!(await deps.authorizeGenerationTenant(identity, generation.tenantId)))
    return { status: 'unknown' };
  if (
    generation.status === 'running' ||
    generation.status === 'requires_action' ||
    generation.terminalPersistencePending
  ) {
    return { status: 'pending' };
  }
  if (generation.status === 'error' || generation.status === 'aborted') return { status: 'failed' };
  if (generation.status !== 'complete') return { status: 'unknown' };
  if (!generation.responseMessageId) return { status: 'unknown' };
  const message = await deps.readMessage(identity.userId, generation.responseMessageId);
  if (
    !message ||
    message.user !== identity.userId ||
    message.conversationId !== admission.conversationId ||
    message.messageId !== generation.responseMessageId ||
    message.isCreatedByUser !== false ||
    message.error ||
    message.unfinished
  )
    return { status: 'unknown' };
  let text = message.text;
  if (Array.isArray(message.content) && message.content.length > 0) {
    const parts: string[] = [];
    for (const part of message.content) {
      if (!part || typeof part !== 'object' || !('type' in part) || part.type !== 'text') continue;
      if (!('text' in part)) return { status: 'unknown' };
      if (typeof part.text === 'string') parts.push(part.text);
      else if (
        part.text &&
        typeof part.text === 'object' &&
        'value' in part.text &&
        typeof part.text.value === 'string'
      )
        parts.push(part.text.value);
      else return { status: 'unknown' };
    }
    if (parts.length === 0) return { status: 'unknown' };
    text = parts.join(' ');
    if (
      !text.trim() &&
      message.content.some(
        (part) => part && typeof part === 'object' && 'type' in part && part.type !== 'text',
      )
    )
      return { status: 'unknown' };
  }
  if (typeof text !== 'string') return { status: 'unknown' };
  const visibleText = text.replace(/:::thinking[\s\S]*?:::/g, '').trim();
  if ((!visibleText && text.trim().length > 0) || visibleText.includes(':::thinking'))
    return { status: 'unknown' };
  return {
    status: 'complete',
    text: visibleText,
    responseMessageId: message.messageId,
    conversationId: message.conversationId,
    ...(generation.completedAt !== undefined && { completedAt: generation.completedAt }),
  };
}

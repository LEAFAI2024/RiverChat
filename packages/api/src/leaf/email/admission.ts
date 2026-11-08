import { createHmac } from 'node:crypto';
import type { PrivateEmailConversationCreateResult } from '@librechat/data-schemas';
import type { GenerationJobManagerClass } from '../../stream/GenerationJobManager';
import type { PrivateEmailActor } from './private';

export type PrivateEmailFirstTurnAdmissionScope = PrivateEmailActor & {
  surface: 'ai';
  projectId: string | null;
  conversationId: string;
  mailboxId: string;
  groupId: string;
  initialAgentId: string | null;
  clientRequestId: string;
  claimToken: string;
};
type Scope = PrivateEmailFirstTurnAdmissionScope;

/** Bind Email preflight to the actual server-owned generation claim. */
export function createPrivateEmailClaimCheck(
  manager: Pick<GenerationJobManagerClass, 'ownsUnstartedGenerationClaim'>,
): (scope: Scope) => Promise<boolean> {
  return (scope: Scope): Promise<boolean> =>
    manager.ownsUnstartedGenerationClaim({
      userId: scope.userId,
      clientRequestId: scope.clientRequestId,
      streamId: scope.conversationId,
      conversationId: scope.conversationId,
      claimToken: scope.claimToken,
    });
}

function validScope(scope: Scope): boolean {
  if (
    scope.surface !== 'ai' ||
    (scope.projectId !== null &&
      (typeof scope.projectId !== 'string' ||
        !scope.projectId.trim() ||
        scope.projectId.trim() !== scope.projectId)) ||
    [
      scope.tenantId,
      scope.userId,
      scope.conversationId,
      scope.mailboxId,
      scope.groupId,
      scope.clientRequestId,
      scope.claimToken,
    ].some((value) => typeof value !== 'string' || value.length === 0 || value.trim() !== value) ||
    typeof scope.sessionId !== 'string' ||
    scope.clientRequestId.length > 128 ||
    scope.claimToken.length > 128 ||
    (scope.initialAgentId !== null &&
      (typeof scope.initialAgentId !== 'string' ||
        scope.initialAgentId.length === 0 ||
        scope.initialAgentId.trim() !== scope.initialAgentId)) ||
    !/^[a-f0-9]{64}$/.test(scope.sessionId)
  )
    return false;
  return true;
}

/** Stable only for the same server-verified operation; never derive from a client-supplied key. */
export function privateEmailAdmissionId(key: Buffer, scope: Scope): string {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error('EMAIL_ADMISSION_KEY_INVALID');
  if (!validScope(scope)) throw new Error('EMAIL_ADMISSION_SCOPE_INVALID');
  return createHmac('sha256', key)
    .update(
      JSON.stringify([
        'private-email-admission-v1',
        scope.surface,
        scope.tenantId,
        scope.userId,
        scope.projectId,
        scope.conversationId,
        scope.mailboxId,
        scope.groupId,
        scope.initialAgentId,
        scope.clientRequestId,
      ]),
    )
    .digest('hex');
}

type AdmissionResult =
  | { ok: true }
  | {
      ok: false;
      code:
        | 'EMAIL_ACCESS_DENIED'
        | 'EMAIL_PRIVATE_CONVERSATION_CONFLICT'
        | 'EMAIL_GENERATION_CLAIM_LOST'
        | 'EMAIL_PRIVATE_CONVERSATION_UNCERTAIN';
      /** Internal-only identity for reconciling a shell that was created before denial. */
      shellId?: string;
    }
  | { ok: false; code: 'EMAIL_PRIVATE_CONVERSATION_INCOMPLETE'; shellId: string };

type Dependencies = {
  /** Check the current generation lease for this exact request and conversation. */
  ownsClaim: (scope: Scope) => Promise<boolean>;
  /** Revalidate the authenticated owner, current Project, Email USE+READ and selected mailbox. */
  authorize: (scope: Scope) => Promise<boolean>;
  /** Create an empty, protected shell through the tenant-scoped data layer. */
  createShell: (scope: Scope) => Promise<PrivateEmailConversationCreateResult>;
  /** Recheck the exact owner, tenant, Project, protected marker and share status. */
  isPrivate: (scope: Scope) => Promise<boolean>;
};

/**
 * Run before message persistence or Memory initialization, with server-owned coordinates.
 * Claim checks are snapshots, not a lock: job creation must atomically fence the same token.
 */
export function createPrivateEmailFirstTurnAdmission(deps: Dependencies) {
  return async (scope: Scope): Promise<AdmissionResult> => {
    const identity = Object.freeze({ ...scope });
    if (!validScope(identity)) return { ok: false, code: 'EMAIL_ACCESS_DENIED' };
    if ((await deps.ownsClaim(identity)) !== true)
      return { ok: false, code: 'EMAIL_GENERATION_CLAIM_LOST' };
    if ((await deps.authorize(identity)) !== true)
      return { ok: false, code: 'EMAIL_ACCESS_DENIED' };
    if ((await deps.ownsClaim(identity)) !== true)
      return { ok: false, code: 'EMAIL_GENERATION_CLAIM_LOST' };
    const created = await deps.createShell(identity);
    if (!created.ok) {
      if (created.code === 'DENIED') return { ok: false, code: 'EMAIL_ACCESS_DENIED' };
      if (created.code === 'CONFLICT')
        return { ok: false, code: 'EMAIL_PRIVATE_CONVERSATION_CONFLICT' };
      if (created.code === 'INCOMPLETE')
        return {
          ok: false,
          code: 'EMAIL_PRIVATE_CONVERSATION_INCOMPLETE',
          shellId: created.shellId,
        };
      throw new Error('EMAIL_PRIVATE_CONVERSATION_CREATE_INVARIANT');
    }
    // Leave a denied shell private: deletion can race a separate retry or write.
    try {
      if ((await deps.authorize(identity)) !== true)
        return { ok: false, code: 'EMAIL_ACCESS_DENIED', shellId: created.shellId };
      if ((await deps.isPrivate(identity)) !== true)
        return { ok: false, code: 'EMAIL_PRIVATE_CONVERSATION_UNCERTAIN' };
      if ((await deps.authorize(identity)) !== true)
        return { ok: false, code: 'EMAIL_ACCESS_DENIED', shellId: created.shellId };
      if ((await deps.ownsClaim(identity)) !== true)
        return { ok: false, code: 'EMAIL_GENERATION_CLAIM_LOST', shellId: created.shellId };
    } catch (error) {
      const failure = new Error('EMAIL_PRIVATE_CONVERSATION_ADMISSION_UNCERTAIN');
      Object.defineProperties(failure, {
        shellId: { value: created.shellId },
        cause: { value: error },
      });
      throw failure;
    }
    return { ok: true };
  };
}

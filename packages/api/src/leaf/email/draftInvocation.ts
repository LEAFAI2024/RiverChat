import { z } from 'zod';
import { createHmac } from 'node:crypto';
import { TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY } from '@librechat/agents';
import type { GenerationJobManagerClass } from '../../stream/GenerationJobManager';
import type { PrivateEmailActor } from './private';

const identifier = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value.trim() === value && !/\p{Cc}/u.test(value));
const invocation = z.object({
  toolCall: z.object({ id: identifier }),
  configurable: z.object({ [TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY]: z.string().max(1024) }),
});
const executionScope = z.tuple([identifier, z.number().int().positive().safe()]);
type OwnerScope = {
  tenantId: string;
  userId: string;
  projectId: string | null;
  conversationId: string;
  mailboxId: string;
};
const ownerScope: z.ZodType<OwnerScope> = z.strictObject({
  tenantId: identifier,
  userId: identifier,
  projectId: identifier.nullable(),
  conversationId: identifier,
  mailboxId: identifier,
});
type GenerationScope = OwnerScope & { responseMessageId: string; generationCreatedAt: number };
type DraftOperation = 'send' | 'create' | 'update';

/** Verify the generation against the current server job, not the model's tool arguments. */
export function createPrivateDraftGenerationVerifier(
  manager: Pick<GenerationJobManagerClass, 'getJob'>,
): (scope: GenerationScope) => Promise<boolean> {
  return async (scope) => {
    const job = await manager.getJob(scope.conversationId);
    return (
      job != null &&
      job.streamId === scope.conversationId &&
      job.status === 'running' &&
      job.abortController.signal.aborted !== true &&
      job.createdAt === scope.generationCreatedAt &&
      job.metadata.userId === scope.userId &&
      job.metadata.tenantId === scope.tenantId &&
      job.metadata.conversationId === scope.conversationId &&
      job.metadata.responseMessageId === scope.responseMessageId
    );
  };
}

type DraftInvocation = {
  readonly toolCall: { readonly id: string };
  readonly configurable: Readonly<Record<typeof TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY, string>>;
};

/** Copy only SDK execution coordinates before any asynchronous authorization. */
export function snapshotPrivateDraftInvocation(config: unknown): DraftInvocation | undefined {
  const parsed = invocation.safeParse(config);
  if (!parsed.success) return undefined;
  return Object.freeze({
    toolCall: Object.freeze({ id: parsed.data.toolCall.id }),
    configurable: Object.freeze({
      [TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY]:
        parsed.data.configurable[TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY],
    }),
  });
}

/** Stable per trusted SDK tool call and owner scope; the model cannot supply the operation ID. */
export function createPrivateDraftOperationResolver(
  key: Buffer,
  scope: OwnerScope,
  verifyGeneration: (scope: GenerationScope) => Promise<boolean>,
) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error('EMAIL_DRAFT_KEY_INVALID');
  if (typeof verifyGeneration !== 'function') throw new Error('EMAIL_DRAFT_GENERATION_INVALID');
  const identity = ownerScope.parse(scope);
  const secret = Buffer.from(key);
  return async (
    config: unknown,
    binding: { sessionId?: string; operation?: DraftOperation } = {},
  ): Promise<string> => {
    const parsed = invocation.safeParse(config);
    if (!parsed.success) throw new Error('EMAIL_DRAFT_INVOCATION_INVALID');
    let raw: unknown;
    try {
      raw = JSON.parse(parsed.data.configurable[TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY]);
    } catch {
      throw new Error('EMAIL_DRAFT_INVOCATION_INVALID');
    }
    const execution = executionScope.safeParse(raw);
    if (!execution.success) throw new Error('EMAIL_DRAFT_INVOCATION_INVALID');
    if (
      (await verifyGeneration({
        ...identity,
        responseMessageId: execution.data[0],
        generationCreatedAt: execution.data[1],
      })) !== true
    )
      throw new Error('EMAIL_DRAFT_GENERATION_INVALID');
    const bytes = createHmac('sha256', secret)
      .update(
        JSON.stringify([
          'private-email-draft-operation-v1',
          identity.tenantId,
          identity.userId,
          identity.projectId,
          identity.conversationId,
          identity.mailboxId,
          binding.sessionId ?? null,
          binding.operation ?? 'send',
          execution.data[0],
          execution.data[1],
          parsed.data.toolCall.id,
        ]),
      )
      .digest()
      .subarray(0, 16);
    bytes[6] = (bytes[6] & 0x0f) | 0x80;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = bytes.toString('hex');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  };
}

/** Derive identity from the same newly resolved actor and mailbox passed to the writer. */
export function createPrivateDraftContextOperationResolver(
  key: Buffer,
  verifyGeneration: (scope: GenerationScope) => Promise<boolean>,
) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error('EMAIL_DRAFT_KEY_INVALID');
  const secret = Buffer.from(key);
  return async (
    config: unknown,
    context: { actor: PrivateEmailActor; mailboxId: string },
    operation: DraftOperation = 'send',
  ): Promise<string> => {
    if (
      !context ||
      context.actor?.surface !== 'ai' ||
      (context.actor.projectId !== null &&
        (typeof context.actor.projectId !== 'string' ||
          !context.actor.projectId.trim() ||
          context.actor.projectId.trim() !== context.actor.projectId)) ||
      !context.actor.conversationId
    )
      throw new Error('EMAIL_DRAFT_ACCESS_DENIED');
    return createPrivateDraftOperationResolver(
      secret,
      {
        tenantId: context.actor.tenantId,
        userId: context.actor.userId,
        projectId: context.actor.projectId,
        conversationId: context.actor.conversationId,
        mailboxId: context.mailboxId,
      },
      verifyGeneration,
    )(config, { sessionId: context.actor.sessionId, operation });
  };
}

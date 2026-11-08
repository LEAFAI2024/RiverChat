import { z } from 'zod';
import type { PrivateEmailAssistantPort } from './assistantTools';
import type { PrivateEmailDraftAssistantPort } from './draftMcp';
import type { PrivateEmailActor } from './private';
import {
  createPrivateDraftContextOperationResolver,
  snapshotPrivateDraftInvocation,
} from './draftInvocation';
import { createPrivateEmailDraftService } from './draftService';
import { createPrivateEmailWriteAccess } from './writeAccess';

type ServiceDependencies = Parameters<typeof createPrivateEmailDraftService>[0];
type Scope = NonNullable<Awaited<ReturnType<ServiceDependencies['authorize']>>>;
type Context = { actor: PrivateEmailActor; mailboxId: string };
type GenerationVerifier = Parameters<typeof createPrivateDraftContextOperationResolver>[1];

function sameActor(a: PrivateEmailActor, b: PrivateEmailActor): boolean {
  return (
    a.surface === 'ai' &&
    b.surface === 'ai' &&
    a.tenantId === b.tenantId &&
    a.userId === b.userId &&
    a.sessionId === b.sessionId &&
    a.projectId === b.projectId &&
    a.conversationId === b.conversationId
  );
}

/** Request-scoped composition; host supplies fresh identity, authorization and an atomic grant consumer. */
export function createPrivateEmailDraftRequestPort(deps: {
  readPort: Pick<PrivateEmailAssistantPort, 'authorizeRead' | 'canUseContext' | 'resolveContext'>;
  authorizeCreate: () => Promise<void>;
  authorizeUpdate?: () => Promise<void>;
  resolveScope: (context: Context, operation: 'create' | 'update') => Promise<Scope | null>;
  service: Omit<ServiceDependencies, 'authorize'>;
  operationKey: Buffer;
  verifyGeneration: GenerationVerifier;
}): PrivateEmailDraftAssistantPort {
  const authorizeOwner = createPrivateEmailWriteAccess({
    readPort: deps.readPort,
    findMailbox: deps.service.findMailbox,
  });
  const resolveId = createPrivateDraftContextOperationResolver(
    deps.operationKey,
    deps.verifyGeneration,
  );
  const operations = new Map<
    string,
    { context: Context; invocation: unknown; operation: 'create' | 'update' }
  >();

  async function currentScope(
    context: Context,
    operation: 'create' | 'update',
  ): Promise<Scope | null> {
    const { actor, mailboxId } = context;
    if (
      actor.surface !== 'ai' ||
      (actor.projectId !== null &&
        (typeof actor.projectId !== 'string' ||
          !actor.projectId.trim() ||
          actor.projectId.trim() !== actor.projectId)) ||
      !actor.conversationId
    )
      return null;
    const ownerScope = await authorizeOwner(actor, mailboxId);
    if (!ownerScope) return null;
    if (operation === 'create') await deps.authorizeCreate();
    else if (deps.authorizeUpdate) await deps.authorizeUpdate();
    else return null;
    const scope = await deps.resolveScope(context, operation);
    if (
      !scope ||
      scope.tenantId !== actor.tenantId ||
      scope.userId !== actor.userId ||
      scope.sessionId !== actor.sessionId ||
      scope.projectId !== actor.projectId ||
      scope.conversationId !== actor.conversationId ||
      scope.mailboxId !== mailboxId ||
      scope.mailboxRevision !== ownerScope.mailboxRevision
    )
      return null;
    return Object.freeze({
      tenantId: scope.tenantId,
      userId: scope.userId,
      sessionId: scope.sessionId,
      projectId: scope.projectId,
      conversationId: scope.conversationId,
      mailboxId: scope.mailboxId,
      mailboxRevision: scope.mailboxRevision,
    });
  }

  return {
    authorizeCreate: deps.authorizeCreate,
    ...(deps.authorizeUpdate && { authorizeUpdate: deps.authorizeUpdate }),
    resolveOperationId: async (invocation, context, operation = 'create') => {
      const snapshot = snapshotPrivateDraftInvocation(invocation);
      const bound = { actor: { ...context.actor }, mailboxId: context.mailboxId };
      if (!(await currentScope(bound, operation))) throw new Error('EMAIL_DRAFT_ACCESS_DENIED');
      const id = await resolveId(snapshot, bound, operation);
      const existing = operations.get(id);
      if (
        existing &&
        (!sameActor(existing.context.actor, bound.actor) ||
          existing.context.mailboxId !== bound.mailboxId ||
          existing.operation !== operation)
      )
        throw new Error('EMAIL_DRAFT_ACCESS_DENIED');
      if (!existing && operations.size >= 128) throw new Error('EMAIL_DRAFT_LIMIT_REACHED');
      operations.set(id, {
        context: bound,
        invocation: snapshot,
        operation,
      });
      return id;
    },
    write: async (actor, mailboxId, input, signal) => {
      const parsed = z
        .object({ operation: z.enum(['create', 'update']), operationId: z.string().uuid() })
        .passthrough()
        .safeParse(input);
      if (!parsed.success) return { ok: false, code: 'EMAIL_DRAFT_ACCESS_DENIED' };
      const entry = operations.get(parsed.data.operationId);
      if (
        !entry ||
        entry.operation !== parsed.data.operation ||
        !sameActor(entry.context.actor, actor) ||
        entry.context.mailboxId !== mailboxId
      )
        return { ok: false, code: 'EMAIL_DRAFT_ACCESS_DENIED' };
      const expectedId = parsed.data.operationId;
      const writer = createPrivateEmailDraftService({
        ...deps.service,
        authorize: async (operation) => {
          const scope = await currentScope(entry.context, operation);
          if (!scope) return null;
          try {
            if ((await resolveId(entry.invocation, entry.context, entry.operation)) !== expectedId)
              return null;
          } catch (error) {
            if (error instanceof Error && error.message === 'EMAIL_DRAFT_GENERATION_INVALID')
              return null;
            throw error;
          }
          return scope;
        },
      });
      return writer(input, signal);
    },
  };
}

import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import type {
  CapabilityEmailReadAclAuthority,
  CapabilityWorkExecutionAuthority,
  PrivateEmailReadEvidenceBinding,
  createPrivateEmailReadEvidence,
} from '@librechat/data-schemas';
import type {
  CapabilityExecutionIdentity,
  CapabilityExecutionScope,
} from 'librechat-data-provider';
import type { PrivateEmailAssistantPort } from './assistantTools';
import { privateEmailReadSchema } from './input';
import { privateEmailEnvelope } from './output';

type Store = ReturnType<typeof createPrivateEmailReadEvidence>;

type Execution = {
  scope: CapabilityExecutionScope;
  workId: string;
  argumentsDigest: string;
  input: Readonly<Record<string, unknown>>;
  operationId: string;
  attemptId: string;
  toolCallId: string;
  signal?: AbortSignal;
  beforeDispatch(): Promise<void>;
};

type Enrollment = Readonly<{
  scope: CapabilityExecutionScope;
  agentIds: readonly string[];
  descriptors: readonly { descriptor: CapabilityExecutionIdentity; registrationVersion: number }[];
}>;

function emailReadOperation(descriptor: CapabilityExecutionIdentity): 'search' | 'read' | null {
  if (
    descriptor.sourceKind !== 'local' ||
    descriptor.sourceRef !== 'private-email:local' ||
    descriptor.sourceRevision !== 'email-capability-worksession-v2' ||
    descriptor.effect !== 'read' ||
    descriptor.executionRole !== 'normal'
  )
    return null;
  if (
    descriptor.capabilityId === 'rc.email.message.search' &&
    descriptor.revision === '4' &&
    descriptor.operation === 'search'
  )
    return 'search';
  if (
    descriptor.capabilityId === 'rc.email.message.read' &&
    descriptor.revision === '3' &&
    descriptor.operation === 'read'
  )
    return 'read';
  return null;
}

type ReadService = {
  authorize(input: { stage: 'publication' | 'invocation' | 'dispatch' }): Promise<boolean>;
  execute(input: Execution): Promise<{
    binding: PrivateEmailReadEvidenceBinding;
    outcomeEvidenceRef: string;
    dispatchStarted: true;
    value: { data: object; source: { responseSha256: string } };
  }>;
};

type ReadServices = {
  search: ReadService;
  read: ReadService;
  evidence: Store;
  emailReadAclAuthority: CapabilityEmailReadAclAuthority;
  evidenceAuthority: Pick<
    CapabilityWorkExecutionAuthority,
    'resolveOutcome' | 'resolveRawCompletion'
  >;
  executionAuthority: CapabilityWorkExecutionAuthority;
};

/** The Host owns the actual execution lifecycle and seals raw completion after execute settles. */
export function createPrivateEmailWorkSessionReadServices(options: {
  scope: CapabilityExecutionScope;
  projectId: string | null;
  port: PrivateEmailAssistantPort;
  createEvidence: (authorizeRead: Parameters<typeof createPrivateEmailReadEvidence>[1]) => Store;
}): ReadServices {
  const { scope, projectId, port } = options;
  const conversationId = scope.conversationId;

  async function resolveCurrent() {
    await port.authorizeRead();
    if (!(await port.canUseContext(projectId, conversationId)))
      throw new Error('EMAIL_ACCESS_DENIED');
    const current = await port.resolveContext(projectId, conversationId);
    const { actor, mailboxId } = current;
    if (
      actor.tenantId !== scope.tenantId ||
      actor.userId !== scope.userId ||
      actor.surface !== 'ai' ||
      actor.projectId !== projectId ||
      actor.conversationId !== conversationId
    )
      throw new Error('EMAIL_ACCESS_DENIED');
    const mailboxRevision = await port.resolveMailboxRevision?.(actor, mailboxId);
    if (mailboxRevision == null || !Number.isSafeInteger(mailboxRevision) || mailboxRevision < 1)
      throw new Error('EMAIL_ACCESS_DENIED');
    return { actor, mailboxId, mailboxRevision };
  }

  function matchesScope(other: CapabilityExecutionScope): boolean {
    return (
      other.tenantId === scope.tenantId &&
      other.userId === scope.userId &&
      other.runId === scope.runId &&
      other.conversationId === conversationId &&
      other.nativeDataScope.kind === scope.nativeDataScope.kind &&
      (other.nativeDataScope.kind === 'absent' ||
        (scope.nativeDataScope.kind === 'tenant' &&
          other.nativeDataScope.tenantId === scope.nativeDataScope.tenantId))
    );
  }

  const denied = { ok: false, error: { code: 'CAPABILITY_DISPATCH_DENIED' } } as const;
  const emailReadAclAuthority = {
    async resolve(input: Enrollment) {
      if (
        !matchesScope(input.scope) ||
        input.descriptors.length !== 2 ||
        new Set(input.descriptors.map(({ descriptor }) => emailReadOperation(descriptor))).size !==
          2 ||
        input.descriptors.some(
          ({ descriptor, registrationVersion }) =>
            !emailReadOperation(descriptor) ||
            !Number.isSafeInteger(registrationVersion) ||
            registrationVersion < 1,
        )
      )
        return denied;
      try {
        await resolveCurrent();
      } catch (error) {
        if (error instanceof Error && error.message === 'EMAIL_ACCESS_DENIED') return denied;
        throw error;
      }
      return {
        ok: true as const,
        value: {
          scope: structuredClone(input.scope),
          agentIds: [...input.agentIds],
          descriptors: input.descriptors.map((entry) => structuredClone(entry)),
        },
      };
    },
  };

  const evidence = options.createEvidence(async (binding) => {
    if (
      binding.tenantId !== scope.tenantId ||
      binding.userId !== scope.userId ||
      binding.runId !== scope.runId ||
      binding.conversationId !== conversationId ||
      binding.nativeDataScope.kind !== scope.nativeDataScope.kind ||
      (binding.nativeDataScope.kind === 'tenant' &&
        (scope.nativeDataScope.kind !== 'tenant' ||
          binding.nativeDataScope.tenantId !== scope.nativeDataScope.tenantId)) ||
      binding.projectId !== projectId
    )
      return false;
    const current = await resolveCurrent();
    return (
      binding.sessionId === current.actor.sessionId &&
      binding.mailboxId === current.mailboxId &&
      binding.mailboxRevision === current.mailboxRevision
    );
  });

  type ProofInput = Parameters<CapabilityWorkExecutionAuthority['resolveOutcome']>[0];

  async function resolveProofBinding(input: ProofInput) {
    const operation = emailReadOperation(input.operation.descriptor);
    if (
      !operation ||
      !matchesScope(input.scope) ||
      !input.attempt.dispatched ||
      input.attempt.runId !== scope.runId ||
      input.attempt.operationId !== input.operation.operationId
    )
      return null;
    const current = await resolveCurrent();
    return {
      ...scope,
      operation,
      projectId,
      sessionId: current.actor.sessionId,
      mailboxId: current.mailboxId,
      mailboxRevision: current.mailboxRevision,
      workId: input.scope.work.reference.referenceId,
      operationId: input.operation.operationId,
      attemptId: input.attempt.attemptId,
      toolCallId: input.attempt.toolCallId,
      argumentsDigest: input.attempt.argumentsDigest,
    };
  }

  const proofIdentity = (input: ProofInput) => ({
    scope: input.scope,
    operationId: input.operation.operationId,
    attemptId: input.attempt.attemptId,
    toolCallId: input.attempt.toolCallId,
    argumentsDigest: input.attempt.argumentsDigest,
    evidenceRef: input.evidenceRef,
  });

  const evidenceAuthority: Pick<
    CapabilityWorkExecutionAuthority,
    'resolveOutcome' | 'resolveRawCompletion'
  > = {
    async resolveOutcome(input) {
      const binding = await resolveProofBinding(input);
      if (!binding || !(await evidence.readOutcome(binding, input.evidenceRef))) return denied;
      return {
        ok: true,
        value: {
          ...proofIdentity(input),
          disposition: { status: 'succeeded', effect: 'none', retry: 'never' },
        },
      };
    },
    async resolveRawCompletion(input) {
      const binding = await resolveProofBinding(input);
      if (!binding || !(await evidence.resolveRawCompletion(binding, input.evidenceRef)))
        return denied;
      return { ok: true, value: proofIdentity(input) };
    },
  };

  const authorizationAttempts = new Set<string>();
  const executionAuthority: CapabilityWorkExecutionAuthority = {
    ...evidenceAuthority,
    async authorizeDispatch(input) {
      if (
        !matchesScope(input.scope) ||
        !emailReadOperation(input.operation.descriptor) ||
        input.attempt.dispatched ||
        input.attempt.dispatchAuthorizationRef !== undefined ||
        input.attempt.runId !== scope.runId ||
        input.attempt.operationId !== input.operation.operationId ||
        authorizationAttempts.has(input.attempt.attemptId) ||
        authorizationAttempts.size >= 256
      )
        return denied;

      // Claim before asynchronous checks so concurrent dispatch cannot mint a second receipt.
      authorizationAttempts.add(input.attempt.attemptId);
      try {
        await resolveCurrent();
        if ((await port.protectConversation(projectId, conversationId)) !== true) return denied;
      } catch {
        return denied;
      }
      return {
        ok: true,
        value: {
          scope: input.scope,
          operation: input.operation,
          attemptId: input.attempt.attemptId,
          argumentsDigest: input.attempt.argumentsDigest,
          authorityRef: input.authorityRef,
          authorizationRef: 'private-email-dispatch:v1:' + randomUUID(),
        },
      };
    },
  };

  function service(operation: 'search' | 'read') {
    return {
      async authorize(): Promise<boolean> {
        await resolveCurrent();
        return true;
      },
      async execute(execution: Execution) {
        const nativeScope = execution.scope.nativeDataScope;
        if (
          execution.scope.tenantId !== scope.tenantId ||
          execution.scope.userId !== scope.userId ||
          execution.scope.runId !== scope.runId ||
          execution.scope.conversationId !== conversationId ||
          nativeScope.kind !== scope.nativeDataScope.kind ||
          (nativeScope.kind === 'tenant' &&
            (scope.nativeDataScope.kind !== 'tenant' ||
              nativeScope.tenantId !== scope.nativeDataScope.tenantId))
        )
          throw new Error('EMAIL_ACCESS_DENIED');
        const parsed = privateEmailReadSchema.safeParse({
          ...execution.input,
          ...(operation === 'search'
            ? { operation: 'search', includeSourceIdentity: true }
            : { operation: 'read_many' }),
        });
        if (!parsed.success || !parsed.data.folder)
          throw new Error('EMAIL_READ_EVIDENCE_INPUT_INVALID');
        const input = parsed.data;
        execution.signal?.throwIfAborted();
        const { actor, mailboxId, mailboxRevision } = await resolveCurrent();
        if ((await port.protectConversation(projectId, conversationId)) !== true)
          throw new Error('EMAIL_ACCESS_DENIED');
        await execution.beforeDispatch();
        execution.signal?.throwIfAborted();
        const result = await port.read(actor, mailboxId, input);
        execution.signal?.throwIfAborted();
        const current = await resolveCurrent();
        if (
          current.actor.sessionId !== actor.sessionId ||
          current.mailboxId !== mailboxId ||
          current.mailboxRevision !== mailboxRevision ||
          !result.ok ||
          result.source.mailboxRevision !== mailboxRevision
        )
          throw new Error('EMAIL_ACCESS_DENIED');
        const value = privateEmailEnvelope(actor, mailboxId, input, result);
        if (!value || Buffer.byteLength(JSON.stringify(value), 'utf8') > port.maxResponseBytes)
          throw new Error('EMAIL_READ_EVIDENCE_RESPONSE_INVALID');
        const coordinates = z
          .object({
            uidValidity: z.string(),
            messages: z.array(
              z.union([
                z.object({ uid: z.string() }),
                z.object({ message: z.object({ uid: z.string() }) }),
              ]),
            ),
          })
          .safeParse(value.data);
        if (!coordinates.success) throw new Error('EMAIL_READ_EVIDENCE_RESPONSE_INVALID');
        const binding = {
          ...scope,
          sessionId: actor.sessionId,
          projectId,
          mailboxId,
          mailboxRevision,
          workId: execution.workId,
          operationId: execution.operationId,
          attemptId: execution.attemptId,
          toolCallId: execution.toolCallId,
          argumentsDigest: execution.argumentsDigest,
          operation,
        };
        const outcomeEvidenceRef = await evidence.recordOutcome(binding, {
          folder: parsed.data.folder,
          responseSha256: value.source.responseSha256,
          uidValidity: coordinates.data.uidValidity,
          uids: coordinates.data.messages.map((item) =>
            'uid' in item ? item.uid : item.message.uid,
          ),
        });
        if (!outcomeEvidenceRef) throw new Error('EMAIL_READ_EVIDENCE_UNAVAILABLE');
        return { binding, outcomeEvidenceRef, dispatchStarted: true, value } as const;
      },
    };
  }
  return {
    search: service('search'),
    read: service('read'),
    evidence,
    emailReadAclAuthority,
    evidenceAuthority,
    executionAuthority,
  };
}

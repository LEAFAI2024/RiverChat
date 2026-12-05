import { randomUUID } from 'node:crypto';
import type {
  CapabilityWorkExecutionAuthority,
  PrivateEmailSendJournal,
} from '@librechat/data-schemas';
import type { CapabilityExecutionScope } from 'librechat-data-provider';
import {
  privateEmailModuleSourceKind,
  privateEmailModuleSourceRef,
  privateEmailModuleSourceRevision,
} from './workSessionModule';

type NativeContext = Parameters<CapabilityWorkExecutionAuthority['authorizeDispatch']>[0];
type ProofInput = Parameters<CapabilityWorkExecutionAuthority['resolveOutcome']>[0];
type Journal = Pick<
  PrivateEmailSendJournal,
  'resolveWorkSessionEvidence' | 'readWorkSessionEvidence' | 'readWorkSessionRawCompletion'
>;

/** The request's native send authority must freshly resolve the current authorized mailbox. */
export function createPrivateEmailWorkSessionSendEvidenceAuthority(options: {
  scope: CapabilityExecutionScope;
  projectId: string | null;
  journal: Journal;
  resolveAuthorizedMailbox: () => Promise<{
    tenantId: string;
    userId: string;
    sessionId: string;
    projectId: string | null;
    conversationId: string;
    mailboxId: string;
    mailboxRevision: number;
  } | null>;
}): CapabilityWorkExecutionAuthority {
  const { scope, journal } = options;
  const denied = { ok: false, error: { code: 'CAPABILITY_DISPATCH_DENIED' } } as const;

  async function resolveBinding(input: NativeContext, dispatched: boolean) {
    const { descriptor } = input.operation;
    if (
      descriptor.sourceKind !== privateEmailModuleSourceKind ||
      descriptor.sourceRef !== privateEmailModuleSourceRef ||
      descriptor.sourceRevision !== privateEmailModuleSourceRevision ||
      descriptor.capabilityId !== 'rc.email.message.send' ||
      descriptor.revision !== '1' ||
      descriptor.operation !== 'send' ||
      descriptor.executionRole !== 'normal' ||
      descriptor.effect !== 'write' ||
      input.scope.tenantId !== scope.tenantId ||
      input.scope.userId !== scope.userId ||
      input.scope.conversationId !== scope.conversationId ||
      input.scope.runId !== scope.runId ||
      input.scope.nativeDataScope.kind !== scope.nativeDataScope.kind ||
      (input.scope.nativeDataScope.kind === 'tenant' &&
        (scope.nativeDataScope.kind !== 'tenant' ||
          input.scope.nativeDataScope.tenantId !== scope.nativeDataScope.tenantId)) ||
      input.attempt.dispatched !== dispatched ||
      input.attempt.runId !== scope.runId ||
      input.attempt.operationId !== input.operation.operationId
    )
      return null;
    const mailbox = await options.resolveAuthorizedMailbox();
    if (
      !mailbox ||
      mailbox.tenantId !== scope.tenantId ||
      mailbox.userId !== scope.userId ||
      mailbox.conversationId !== scope.conversationId ||
      mailbox.projectId !== options.projectId
    )
      return null;
    const binding = {
      ...mailbox,
      operationId: input.operation.operationId,
      attemptId: input.attempt.attemptId,
      toolCallId: input.attempt.toolCallId,
    };
    const outcome = await journal.resolveWorkSessionEvidence(binding);
    if (!outcome) return null;
    const workScope = {
      workId: input.scope.work.reference.referenceId,
      argumentsDigest: input.attempt.argumentsDigest,
    };
    return {
      ...binding,
      ...workScope,
      workScope,
      nativeAttemptId: outcome.nativeAttemptId,
      evidenceRef: outcome.evidenceRef,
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

  const dispatchClaims = new Set<string>();
  return {
    async authorizeDispatch(input) {
      if (
        input.attempt.dispatchAuthorizationRef !== undefined ||
        dispatchClaims.has(input.attempt.attemptId) ||
        dispatchClaims.size >= 256
      )
        return denied;
      dispatchClaims.add(input.attempt.attemptId);
      const binding = await resolveBinding(input, false);
      if (!binding || (await journal.readWorkSessionEvidence(binding))?.state !== 'dispatching')
        return denied;
      return {
        ok: true,
        value: {
          scope: input.scope,
          operation: input.operation,
          attemptId: input.attempt.attemptId,
          argumentsDigest: input.attempt.argumentsDigest,
          authorityRef: input.authorityRef,
          authorizationRef: `private-email-send-dispatch:v1:${randomUUID()}`,
        },
      };
    },
    async resolveOutcome(input) {
      const binding = await resolveBinding(input, true);
      if (!binding || binding.evidenceRef !== input.evidenceRef) return denied;
      const evidence = await journal.readWorkSessionEvidence(binding);
      if (evidence?.state === 'sent')
        return {
          ok: true,
          value: {
            ...proofIdentity(input),
            disposition: { status: 'succeeded', effect: 'accepted', retry: 'never' },
          },
        };
      if (evidence?.state === 'dispatching')
        return {
          ok: true,
          value: {
            ...proofIdentity(input),
            disposition: {
              status: 'uncertain',
              effect: 'unknown',
              retry: 'reconcile_only',
              code: 'EMAIL_SEND_OUTCOME_UNCERTAIN',
            },
          },
        };
      return denied;
    },
    async resolveRawCompletion(input) {
      const binding = await resolveBinding(input, true);
      if (!binding || !(await journal.readWorkSessionRawCompletion(binding, input.evidenceRef)))
        return denied;
      return { ok: true, value: proofIdentity(input) };
    },
  };
}

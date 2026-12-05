import type { PrivateEmailSendAssistantPort } from './sendMcp';
import type {
  PrivateEmailHubExecution,
  PrivateEmailHubOperationService,
} from './workSessionModule';
import { WorkSessionSourceEvidenceError } from '../../mcp/workSession';
import { parsePrivateEmailSendToolInput } from './sendMcp';

/** Run the already request-bound native sender and seal raw completion after it settles. */
export function createPrivateEmailWorkSessionSendService(
  port: PrivateEmailSendAssistantPort,
): PrivateEmailHubOperationService {
  if (!port.workSession) throw new Error('EMAIL_HUB_NATIVE_ADAPTER_UNAVAILABLE');
  const { journal, resolveAuthorizedMailbox } = port.workSession;

  async function resolveBinding(
    input: Pick<
      PrivateEmailHubExecution,
      'operationId' | 'attemptId' | 'toolCallId' | 'workId' | 'argumentsDigest'
    >,
  ) {
    const mailbox = await resolveAuthorizedMailbox();
    const identity = {
      ...mailbox,
      operationId: input.operationId,
      attemptId: input.attemptId,
      toolCallId: input.toolCallId,
    };
    const evidence = await journal.resolveWorkSessionEvidence(identity);
    if (!evidence) return null;
    return {
      ...identity,
      workId: input.workId,
      argumentsDigest: input.argumentsDigest,
      workScope: { workId: input.workId, argumentsDigest: input.argumentsDigest },
      nativeAttemptId: evidence.nativeAttemptId,
      evidenceRef: evidence.evidenceRef,
    };
  }

  return {
    async authorize() {
      await resolveAuthorizedMailbox();
      return true;
    },
    async execute(input) {
      const invocation = input.nativeInvocation;
      if (!invocation || typeof invocation !== 'object' || !('sdkConfig' in invocation))
        throw new Error('CAPABILITY_CONTEXT_REQUIRED');
      const mailbox = await resolveAuthorizedMailbox();
      if (
        mailbox.tenantId !== input.scope.tenantId ||
        mailbox.userId !== input.scope.userId ||
        mailbox.conversationId !== input.scope.conversationId
      )
        throw new Error('CAPABILITY_CONTEXT_MISMATCH');
      let dispatched = false;
      const result = await port.send(
        parsePrivateEmailSendToolInput(input.input),
        invocation.sdkConfig,
        input.signal ?? new AbortController().signal,
        {
          operationId: input.operationId,
          attemptId: input.attemptId,
          toolCallId: input.toolCallId,
          workId: input.workId,
          argumentsDigest: input.argumentsDigest,
          beforeDispatch: async () => {
            await input.beforeDispatch();
            dispatched = true;
          },
        },
      );
      if (!dispatched)
        throw new Error(result.ok ? 'EMAIL_HUB_DISPATCH_FENCE_INVALID' : result.code);
      const binding = await resolveBinding(input);
      if (!binding) throw new Error('EMAIL_HUB_SOURCE_EVIDENCE_INVALID');
      const error = () =>
        new WorkSessionSourceEvidenceError(
          {
            operationId: input.operationId,
            attemptId: input.attemptId,
            toolCallId: input.toolCallId,
            outcomeEvidenceRef: binding.evidenceRef,
          },
          { cause: new Error(result.ok ? 'EMAIL_SEND_RAW_COMPLETION_UNAVAILABLE' : result.code) },
        );
      if (!result.ok) throw error();
      const rawEvidenceRef = await journal.recordWorkSessionRawCompletion(binding);
      if (!rawEvidenceRef || rawEvidenceRef === binding.evidenceRef) throw error();
      return {
        outcomeEvidenceRef: binding.evidenceRef,
        rawEvidenceRef,
        dispatchStarted: true,
        value: 'EMAIL_SEND_ACCEPTED',
      };
    },
    async verifyOutcomeEvidence(result) {
      const binding = await resolveBinding(result);
      return (
        binding !== null &&
        binding.evidenceRef === result.outcomeEvidenceRef &&
        (await journal.readWorkSessionRawCompletion(binding, result.rawEvidenceRef))
      );
    },
  };
}

import { z } from 'zod';
import { createHash } from 'node:crypto';
import { toJsonSchema } from '@librechat/agents';
import type {
  createPrivateEmailReadEvidence,
  PrivateEmailReadEvidenceBinding,
} from '@librechat/data-schemas';
import type {
  CapabilityExecutionDescriptor,
  CapabilityExecutionScope,
} from 'librechat-data-provider';
import type {
  CapabilityModuleDefinition,
  CapabilityModuleContext,
} from '../../mcp/capabilityModule';
import type { CapabilityArgumentResult } from '../../mcp/execution';
import type { WorkSessionAdapter } from '../../mcp/workSession';
import { WorkSessionSourceEvidenceError } from '../../mcp/workSession';
import { emailSearchDate, imapIdentity, safeText } from './input';
import { PRIVATE_EMAIL_HUB_TOOL_NAMES } from './toolNames';
import { privateEmailSendInputSchema } from './sendInput';
import { privateEmailDraftSchema } from './draft';

export const privateEmailModuleId = 'riverchat.private-email';
export const privateEmailModuleSourceKind = 'local' as const;
export const privateEmailModuleSourceRef = 'private-email:local';
export const privateEmailModuleSourceRevision = 'email-capability-worksession-v2';

const searchInput = z
  .strictObject({
    folder: safeText(255),
    query: safeText(256).optional(),
    since: emailSearchDate.optional(),
    before: emailSearchDate.optional(),
    cursor: z.string().min(1).max(2048).optional(),
  })
  .superRefine((input, context) => {
    if (!input.query && !input.since && !input.before) {
      context.addIssue({ code: 'custom', message: 'Email search needs a query or date range.' });
    }
    if (input.since && input.before && input.since >= input.before) {
      context.addIssue({ code: 'custom', message: 'Email search date range is invalid.' });
    }
  });

const readInput = z
  .strictObject({
    folder: safeText(255),
    uids: z.array(imapIdentity).min(1).max(50),
    bodyMaxBytes: z.number().int().min(1).max(16384).optional(),
    uidValidity: imapIdentity,
  })
  .superRefine((input, context) => {
    if (new Set(input.uids).size !== input.uids.length) {
      context.addIssue({
        code: 'custom',
        message: 'Supply unique UIDs with the current UID validity.',
      });
    }
  });

const draftCreateInput = privateEmailDraftSchema.options[0].omit({
  operationId: true,
  operation: true,
});
const draftUpdateInput = privateEmailDraftSchema.options[1].omit({
  operationId: true,
  operation: true,
});

export type PrivateEmailHubOperation = 'search' | 'read' | 'draft.create' | 'draft.update' | 'send';

export type PrivateEmailHubExecution = {
  scope: CapabilityExecutionScope;
  workId: string;
  argumentsDigest: string;
  input: Readonly<Record<string, unknown>>;
  operationId: string;
  attemptId: string;
  toolCallId: string;
  nativeInvocation?: unknown;
  signal?: AbortSignal;
  beforeDispatch(): Promise<void>;
};

export type PrivateEmailHubOutcome = {
  outcomeEvidenceRef: string;
  dispatchStarted: boolean;
  value?: unknown;
};

export type PrivateEmailHubReadOutcome = PrivateEmailHubOutcome & {
  binding: PrivateEmailReadEvidenceBinding;
};

export type PrivateEmailHubNonReadOutcome = PrivateEmailHubOutcome & {
  rawEvidenceRef: string;
};

type PrivateEmailReadEvidenceStore = Pick<
  ReturnType<typeof createPrivateEmailReadEvidence>,
  'readOutcome' | 'recordRawCompletion' | 'resolveRawCompletion'
>;

type NativeInvocationContext = {
  requestId: string;
  tenantId: string;
  userId: string;
  runId: string;
  conversationId: string;
  nativeDataScope: CapabilityExecutionScope['nativeDataScope'];
  toolCallId: string;
  executingAgentId: string;
};

type NativeInvocationResolver = {
  resolveExecutionContext(input: {
    toolCallId: string;
    executingAgentId: string;
  }): NativeInvocationContext;
};

function sameNativeScope(
  left: CapabilityExecutionScope['nativeDataScope'],
  right: CapabilityExecutionScope['nativeDataScope'],
): boolean {
  return (
    left.kind === right.kind &&
    (left.kind === 'absent' || (right.kind === 'tenant' && left.tenantId === right.tenantId))
  );
}

/** Request-bound source adapter services; implementations must use Email's native ACL and journals. */
export type PrivateEmailHubOperationService = {
  authorize(input: {
    stage: 'publication' | 'invocation' | 'dispatch';
    executingAgentId: string;
    arguments?: Readonly<Record<string, unknown>>;
    nativeInvocation?: unknown;
  }): Promise<boolean>;
  /** Search/read results carry the exact source evidence binding; other operations return a raw ref. */
  execute(
    input: PrivateEmailHubExecution,
  ): Promise<PrivateEmailHubReadOutcome | PrivateEmailHubNonReadOutcome>;
  /** Used only for non-read operations with their own source journal. */
  verifyOutcomeEvidence?(
    input: PrivateEmailHubNonReadOutcome &
      Pick<
        PrivateEmailHubExecution,
        'workId' | 'argumentsDigest' | 'operationId' | 'attemptId' | 'toolCallId'
      >,
  ): Promise<boolean>;
};

/** This object is supplied by the authenticated Agent host per request and never persisted. */
export type PrivateEmailHubRequestServices = {
  privateEmail: {
    operations: Readonly<
      Partial<Record<PrivateEmailHubOperation, PrivateEmailHubOperationService>>
    >;
    readEvidence?: PrivateEmailReadEvidenceStore;
  };
};

const isReadOperation = (operation: PrivateEmailHubOperation): operation is 'search' | 'read' =>
  operation === 'search' || operation === 'read';

function getOperationService(
  context: CapabilityModuleContext,
  operation: PrivateEmailHubOperation,
): PrivateEmailHubOperationService {
  if (
    context.requestServices === null ||
    typeof context.requestServices !== 'object' ||
    Array.isArray(context.requestServices)
  ) {
    throw new Error('EMAIL_HUB_NATIVE_ADAPTER_UNAVAILABLE');
  }
  const services = context.requestServices as Partial<PrivateEmailHubRequestServices>;
  const service = services.privateEmail?.operations?.[operation];
  if (
    !service ||
    typeof service.authorize !== 'function' ||
    typeof service.execute !== 'function' ||
    (!isReadOperation(operation) && typeof service.verifyOutcomeEvidence !== 'function')
  ) {
    throw new Error('EMAIL_HUB_NATIVE_ADAPTER_UNAVAILABLE');
  }
  return service;
}

function getReadEvidence(context: CapabilityModuleContext): PrivateEmailReadEvidenceStore {
  const requestServices = context.requestServices as Partial<PrivateEmailHubRequestServices> | null;
  const evidence = requestServices?.privateEmail?.readEvidence;
  if (
    !evidence ||
    typeof evidence.readOutcome !== 'function' ||
    typeof evidence.recordRawCompletion !== 'function' ||
    typeof evidence.resolveRawCompletion !== 'function'
  )
    throw new Error('EMAIL_HUB_NATIVE_ADAPTER_UNAVAILABLE');
  return evidence;
}

function matchesReadBinding(
  binding: PrivateEmailReadEvidenceBinding,
  input: Parameters<WorkSessionAdapter['execute']>[0],
  operation: 'search' | 'read',
  scope: CapabilityExecutionScope,
): boolean {
  const nativeScope = binding.nativeDataScope;
  return (
    binding.tenantId === scope.tenantId &&
    binding.userId === scope.userId &&
    binding.runId === scope.runId &&
    binding.conversationId === scope.conversationId &&
    nativeScope.kind === scope.nativeDataScope.kind &&
    (nativeScope.kind !== 'tenant' ||
      (scope.nativeDataScope.kind === 'tenant' &&
        nativeScope.tenantId === scope.nativeDataScope.tenantId)) &&
    binding.workId === input.workId &&
    binding.operationId === input.operationId &&
    binding.attemptId === input.attemptId &&
    binding.toolCallId === input.toolCallId &&
    binding.argumentsDigest === input.argumentsDigest &&
    binding.operation === operation
  );
}

function createAdapter(
  descriptor: CapabilityExecutionDescriptor,
  operation: PrivateEmailHubOperation,
  schema: z.ZodType,
): CapabilityModuleDefinition['operations'][number]['createAdapter'] {
  return (context) => {
    const service = getOperationService(context, operation);
    const readEvidence = isReadOperation(operation) ? getReadEvidence(context) : undefined;
    const adapter: WorkSessionAdapter = {
      descriptor,
      parse(input): CapabilityArgumentResult {
        const parsed = schema.safeParse(input);
        return parsed.success
          ? { ok: true, value: parsed.data as Readonly<Record<string, unknown>> }
          : { ok: false, code: 'CAPABILITY_ARGUMENTS_INVALID' };
      },
      // WorkSession markDispatched is the sole final native ACL fence. The injected
      // Email execution authority performs the fresh native check there and persists
      // its one-use authorization receipt, so this adapter must not repeat that check.
      authorize: async (input) =>
        isReadOperation(operation) || input.stage === 'dispatch'
          ? true
          : (await service.authorize(input)) === true,
      execute: async (input) => {
        if (isReadOperation(operation)) {
          const resolver = (input.nativeInvocation as NativeInvocationResolver | undefined)
            ?.resolveExecutionContext;
          if (typeof resolver !== 'function') throw new Error('CAPABILITY_CONTEXT_REQUIRED');
          const identity = resolver({
            toolCallId: input.toolCallId,
            executingAgentId: input.executingAgentId,
          });
          if (
            !identity ||
            identity.requestId !== context.requestId ||
            identity.tenantId !== context.scope.tenantId ||
            identity.userId !== context.scope.userId ||
            identity.runId !== context.scope.runId ||
            identity.conversationId !== context.scope.conversationId ||
            !sameNativeScope(identity.nativeDataScope, context.scope.nativeDataScope) ||
            identity.toolCallId !== input.toolCallId ||
            identity.executingAgentId !== input.executingAgentId
          )
            throw new Error('CAPABILITY_CONTEXT_MISMATCH');
        }
        let dispatchCalls = 0;
        let dispatchFenceGranted = false;
        const result = await service.execute({
          scope: context.scope,
          workId: input.workId,
          argumentsDigest: input.argumentsDigest,
          input: input.arguments,
          operationId: input.operationId,
          attemptId: input.attemptId,
          toolCallId: input.toolCallId,
          ...(input.nativeInvocation !== undefined && { nativeInvocation: input.nativeInvocation }),
          ...(input.signal !== undefined && { signal: input.signal }),
          beforeDispatch: async () => {
            dispatchCalls += 1;
            if (dispatchCalls !== 1) throw new Error('EMAIL_HUB_DISPATCH_FENCE_INVALID');
            await input.beforeDispatch();
            dispatchFenceGranted = true;
          },
        });
        if (
          typeof result?.outcomeEvidenceRef !== 'string' ||
          result.outcomeEvidenceRef.length === 0 ||
          result.outcomeEvidenceRef.trim() !== result.outcomeEvidenceRef ||
          typeof result.dispatchStarted !== 'boolean' ||
          (result.dispatchStarted && !dispatchFenceGranted)
        )
          throw new Error('EMAIL_HUB_SOURCE_EVIDENCE_INVALID');

        if (isReadOperation(operation)) {
          const readResult = result as PrivateEmailHubReadOutcome;
          if (
            !readEvidence ||
            readResult.dispatchStarted !== true ||
            !matchesReadBinding(readResult.binding, input, operation, context.scope)
          )
            throw new Error('EMAIL_HUB_SOURCE_EVIDENCE_INVALID');

          let sourceOutcome: Awaited<ReturnType<PrivateEmailReadEvidenceStore['readOutcome']>>;
          try {
            sourceOutcome = await readEvidence.readOutcome(
              readResult.binding,
              readResult.outcomeEvidenceRef,
            );
          } catch (cause) {
            throw new WorkSessionSourceEvidenceError(
              {
                operationId: input.operationId,
                attemptId: input.attemptId,
                toolCallId: input.toolCallId,
                outcomeEvidenceRef: readResult.outcomeEvidenceRef,
              },
              { cause },
            );
          }
          if (!sourceOutcome) throw new Error('EMAIL_HUB_SOURCE_EVIDENCE_INVALID');

          const envelope = z
            .object({
              data: z.unknown(),
              source: z
                .object({ responseSha256: z.string().regex(/^[a-f0-9]{64}$/) })
                .passthrough(),
            })
            .passthrough()
            .safeParse(readResult.value);
          if (!envelope.success) throw new Error('EMAIL_HUB_SOURCE_EVIDENCE_INVALID');
          const responseJson = JSON.stringify(envelope.data.data);
          if (
            typeof responseJson !== 'string' ||
            envelope.data.source.responseSha256 !== sourceOutcome.responseSha256 ||
            createHash('sha256').update(responseJson, 'utf8').digest('hex') !==
              sourceOutcome.responseSha256
          )
            throw new Error('EMAIL_HUB_SOURCE_EVIDENCE_INVALID');

          // Match the native Email tool's JSON text result at the Agent boundary.
          const toolResult = JSON.stringify(envelope.data);
          let rawEvidenceRef: string | null;
          try {
            rawEvidenceRef = await readEvidence.recordRawCompletion(
              readResult.binding,
              readResult.outcomeEvidenceRef,
            );
          } catch (cause) {
            throw new WorkSessionSourceEvidenceError(
              {
                operationId: input.operationId,
                attemptId: input.attemptId,
                toolCallId: input.toolCallId,
                outcomeEvidenceRef: readResult.outcomeEvidenceRef,
              },
              { cause },
            );
          }
          if (
            typeof rawEvidenceRef !== 'string' ||
            rawEvidenceRef.length === 0 ||
            rawEvidenceRef.trim() !== rawEvidenceRef ||
            rawEvidenceRef === readResult.outcomeEvidenceRef
          ) {
            throw new WorkSessionSourceEvidenceError(
              {
                operationId: input.operationId,
                attemptId: input.attemptId,
                toolCallId: input.toolCallId,
                outcomeEvidenceRef: readResult.outcomeEvidenceRef,
              },
              { cause: new Error('EMAIL_READ_RAW_COMPLETION_UNAVAILABLE') },
            );
          }
          return {
            outcomeEvidenceRef: readResult.outcomeEvidenceRef,
            rawEvidenceRef,
            dispatchStarted: true,
            value: toolResult,
          };
        }

        const nonReadResult = result as PrivateEmailHubNonReadOutcome;
        if (
          typeof nonReadResult.rawEvidenceRef !== 'string' ||
          nonReadResult.rawEvidenceRef.length === 0 ||
          nonReadResult.rawEvidenceRef.trim() !== nonReadResult.rawEvidenceRef ||
          nonReadResult.rawEvidenceRef === nonReadResult.outcomeEvidenceRef ||
          !service.verifyOutcomeEvidence ||
          !(await service.verifyOutcomeEvidence({
            ...nonReadResult,
            workId: input.workId,
            argumentsDigest: input.argumentsDigest,
            operationId: input.operationId,
            attemptId: input.attemptId,
            toolCallId: input.toolCallId,
          }))
        )
          throw new Error('EMAIL_HUB_SOURCE_EVIDENCE_INVALID');
        return nonReadResult;
      },
    };
    return adapter;
  };
}

function descriptor(input: {
  capabilityId: string;
  revision: string;
  operation: string;
  effect: CapabilityExecutionDescriptor['effect'];
  toolName: string;
  description: string;
  schema: z.ZodType;
}): CapabilityExecutionDescriptor {
  return {
    capabilityId: input.capabilityId,
    revision: input.revision,
    operation: input.operation,
    effect: input.effect,
    executionRole: 'normal',
    sourceKind: privateEmailModuleSourceKind,
    sourceRef: privateEmailModuleSourceRef,
    sourceRevision: privateEmailModuleSourceRevision,
    toolName: input.toolName,
    description: input.description,
    inputSchema: toJsonSchema(input.schema) as Record<string, unknown>,
  };
}

function operation(
  input: Parameters<typeof descriptor>[0],
  sourceOperation: PrivateEmailHubOperation,
) {
  const capabilityDescriptor = descriptor(input);
  return {
    descriptor: capabilityDescriptor,
    createAdapter: createAdapter(capabilityDescriptor, sourceOperation, input.schema),
  };
}

const operations: CapabilityModuleDefinition['operations'] = [
  operation(
    {
      capabilityId: 'rc.email.message.search',
      revision: '4',
      operation: 'search',
      effect: 'read',
      toolName: PRIVATE_EMAIL_HUB_TOOL_NAMES[0],
      description:
        'Search the authenticated user’s private mailbox. Continue with the returned cursor when available.',
      schema: searchInput,
    },
    'search',
  ),
  operation(
    {
      capabilityId: 'rc.email.message.read',
      revision: '3',
      operation: 'read',
      effect: 'read',
      toolName: PRIVATE_EMAIL_HUB_TOOL_NAMES[1],
      description: 'Read selected messages from the authenticated user’s private mailbox.',
      schema: readInput,
    },
    'read',
  ),
  operation(
    {
      capabilityId: 'rc.email.draft.create',
      revision: '1',
      operation: 'draft.create',
      effect: 'write',
      toolName: PRIVATE_EMAIL_HUB_TOOL_NAMES[2],
      description: 'Create an unsent draft in the authenticated user’s private mailbox.',
      schema: draftCreateInput,
    },
    'draft.create',
  ),
  operation(
    {
      capabilityId: 'rc.email.draft.update',
      revision: '1',
      operation: 'draft.update',
      effect: 'write',
      toolName: PRIVATE_EMAIL_HUB_TOOL_NAMES[3],
      description: 'Update an existing draft in the authenticated user’s private mailbox.',
      schema: draftUpdateInput,
    },
    'draft.update',
  ),
  operation(
    {
      capabilityId: 'rc.email.message.send',
      revision: '1',
      operation: 'send',
      effect: 'write',
      toolName: PRIVATE_EMAIL_HUB_TOOL_NAMES[4],
      description:
        'Send a user-authorized email after native validation, CRS assessment, and any required approval.',
      schema: privateEmailSendInputSchema,
    },
    'send',
  ),
];

/** Email-owned static module definition for K's exact registration/readback and WorkSession mount. */
export const privateEmailCapabilityModule: CapabilityModuleDefinition = Object.freeze({
  moduleId: privateEmailModuleId,
  sourceKind: privateEmailModuleSourceKind,
  sourceRef: privateEmailModuleSourceRef,
  sourceRevision: privateEmailModuleSourceRevision,
  operations,
});

/** Search/read-only mount used by the persisted Email read enrollment. */
export const privateEmailReadCapabilityModule: CapabilityModuleDefinition = Object.freeze({
  moduleId: privateEmailModuleId,
  sourceKind: privateEmailModuleSourceKind,
  sourceRef: privateEmailModuleSourceRef,
  sourceRevision: privateEmailModuleSourceRevision,
  operations: Object.freeze(operations.slice(0, 2)),
});

/** Send-only mount for the separate persisted send work enrollment. */
export const privateEmailSendCapabilityModule: CapabilityModuleDefinition = Object.freeze({
  ...privateEmailCapabilityModule,
  operations: Object.freeze(operations.filter(({ descriptor }) => descriptor.operation === 'send')),
});

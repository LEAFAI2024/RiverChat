import { createHash } from 'node:crypto';
import type { ToolApprovalDecisionMap, HookCallback } from '@librechat/agents';
import type { Agents } from 'librechat-data-provider';
import type { ResolvedToolApprovalHook } from '../agents/hitl/hooks';
import type { WhatsAppSendAction } from '../leaf/whatsapp/inputs';
import { privateEmailSendInputSchema } from '../leaf/email/sendInput';
import { whatsappSendActionSchema } from '../leaf/whatsapp/inputs';

export const whatsappSendActionToolName = 'leaf_company_whatsapp_send';
const sendTool = whatsappSendActionToolName;
export const privateEmailSendActionToolName = 'leaf_private_email_send';
export const whatsappActionToolNames: readonly string[] = Object.freeze([
  'leaf_company_whatsapp_lines',
  'leaf_company_whatsapp_chats',
  'leaf_company_whatsapp_messages',
  sendTool,
]);
export interface ActionApprovalGeneration {
  readonly userId: string;
  readonly conversationId: string;
  readonly runEpoch: number;
  readonly assistantMessageId: string;
}
export interface ActionApprovalScope extends ActionApprovalGeneration {
  /** Native chat namespace; absent only for a matching single-tenant native claim. */
  readonly tenantId?: string;
  /** Verified request identity namespace used by the native generation store. */
  readonly generationTenantId?: string;
}
export interface ActionApprovalReceipt extends ActionApprovalScope {
  /** Native approval batch ID; domain actions additionally key by toolCallId. */
  readonly actionId: string;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly argumentsDigest: string;
  readonly proposedArgumentsDigest: string;
  readonly decision: 'approve' | 'reject' | 'edit';
  readonly finalArguments?: Readonly<WhatsAppSendAction>;
  readonly emailOriginalText?: Readonly<{
    to: string[];
    cc: string[];
    bcc: string[];
    subject: string;
    text: string;
  }>;
  readonly emailEditedArguments?: Readonly<Record<string, unknown>>;
  readonly humanEditedText?: boolean;
  readonly claimReference: string;
  readonly recordedAt: string;
}
export class ActionApprovalError extends Error {
  constructor(
    readonly code:
      | 'ACTION_APPROVAL_INVALID'
      | 'ACTION_APPROVAL_CLAIM_INVALID'
      | 'ACTION_APPROVAL_REQUIRED'
      | 'ACTION_APPROVAL_CONFLICT'
      | 'ACTION_APPROVAL_REJECTED'
      | 'ACTION_APPROVAL_RECORDER_REQUIRED',
  ) {
    super(code);
    this.name = 'ActionApprovalError';
  }
}
export interface ActionApprovalCallbacks {
  /** Must persist approval/rejection evidence; rejection never reaches the send tool. */
  recordDecision: (receipt: ActionApprovalReceipt) => Promise<void>;
  /** The caller performs source, policy and score checks before requesting review. */
  beforeReview: NonNullable<ResolvedToolApprovalHook['hook']>;
  /** Static denials do not invoke the tool; the caller records their actual outcome. */
  onDenied?: HookCallback<'PermissionDenied'>;
  /** Optional action-specific choices. Omission preserves the WhatsApp defaults. */
  allowedDecisions?: readonly ('approve' | 'reject' | 'edit')[];
  /** Outbound action names whose content decision is produced by the CRS assessment. */
  crsGateToolNames?: readonly string[];
}
interface Entry {
  callbacks?: ActionApprovalCallbacks;
  toolCallbacks?: Map<string, ActionApprovalCallbacks>;
  decisionRecorders?: Map<string, ActionApprovalCallbacks['recordDecision']>;
  generation?: Readonly<ActionApprovalGeneration>;
  receipts?: ReadonlyMap<string, ActionApprovalReceipt>;
  fingerprint?: string;
  failed?: boolean;
  binding?: boolean;
}
const entries = new WeakMap<object, Entry>();

/** A verified native resume has no new user-message persistence promise. This is not execution authority. */
export function hasConsumedActionApproval(
  response: object,
  userId: string,
  toolName?: string,
): boolean {
  const current = entries.get(response);
  return (
    current?.failed !== true &&
    current?.generation?.userId === userId &&
    current.receipts != null &&
    current.receipts.size > 0 &&
    (toolName === undefined ||
      [...current.receipts.values()].some((receipt) => receipt.toolName === toolName))
  );
}

/** Source evidence only. A subsequent tool call must obtain its own execution decision. */
export function resolveConsumedActionSourceReceipt(
  response: object,
  userId: string,
  toolCallId?: string,
): ActionApprovalReceipt | undefined {
  resolveActionApprovalGeneration(response, userId);
  const receipts = entries.get(response)?.receipts;
  return toolCallId === undefined ? receipts?.values().next().value : receipts?.get(toolCallId);
}
const validId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.trim() === value && !value.includes('\0');
const epoch = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
function canonical(value: unknown, seen = new Set<object>()): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string')
    return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (typeof value !== 'object' || seen.has(value))
    throw new ActionApprovalError('ACTION_APPROVAL_INVALID');
  seen.add(value);
  let result: string;
  if (Array.isArray(value)) {
    if (
      Object.keys(value).length !== value.length ||
      Object.keys(value).some((key, index) => key !== String(index))
    )
      throw new ActionApprovalError('ACTION_APPROVAL_INVALID');
    result = `[${value.map((item) => canonical(item, seen)).join(',')}]`;
  } else {
    const prototype: object | null = Object.getPrototypeOf(value);
    if (prototype !== null && Object.getPrototypeOf(prototype) !== null)
      throw new ActionApprovalError('ACTION_APPROVAL_INVALID');
    result = `{${Object.keys(value)
      .sort()
      .map((key) => {
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (!descriptor || !('value' in descriptor))
          throw new ActionApprovalError('ACTION_APPROVAL_INVALID');
        return `${JSON.stringify(key)}:${canonical(descriptor.value, seen)}`;
      })
      .join(',')}}`;
  }
  seen.delete(value);
  return result;
}
export function digestActionApprovalArguments(input: unknown): string {
  return createHash('sha256').update(canonical(input)).digest('hex');
}
function entry(response: object): Entry {
  const existing = entries.get(response);
  if (existing) return existing;
  const created: Entry = {};
  entries.set(response, created);
  return created;
}
function bindGeneration(state: Entry, input: ActionApprovalGeneration | undefined): void {
  if (state.failed) throw new ActionApprovalError('ACTION_APPROVAL_CONFLICT');
  if (
    !input ||
    ![input.userId, input.conversationId, input.assistantMessageId].every(validId) ||
    !epoch(input.runEpoch)
  ) {
    state.failed = true;
    throw new ActionApprovalError('ACTION_APPROVAL_INVALID');
  }
  const generation = Object.freeze({
    userId: input.userId,
    conversationId: input.conversationId,
    assistantMessageId: input.assistantMessageId,
    runEpoch: input.runEpoch,
  });
  if (
    state.generation &&
    (state.generation.userId !== generation.userId ||
      state.generation.conversationId !== generation.conversationId ||
      state.generation.assistantMessageId !== generation.assistantMessageId ||
      state.generation.runEpoch !== generation.runEpoch)
  ) {
    state.failed = true;
    throw new ActionApprovalError('ACTION_APPROVAL_CONFLICT');
  }
  state.generation ??= generation;
}
/** Server-owned generation only; hook runId and model/request arguments are not run epochs. */
export function resolveActionApprovalGeneration(
  response: object,
  userId: string,
): Readonly<ActionApprovalGeneration> {
  const state = entries.get(response);
  if (state?.failed) throw new ActionApprovalError('ACTION_APPROVAL_CONFLICT');
  if (!state?.generation) throw new ActionApprovalError('ACTION_APPROVAL_REQUIRED');
  if (state.generation.userId !== userId) throw new ActionApprovalError('ACTION_APPROVAL_CONFLICT');
  return state.generation;
}
/** Registration is request-bound. There is no global hook registry or model-visible capability. */
export function bindActionApprovalCallbacks(
  response: object,
  callbacks: ActionApprovalCallbacks,
): void {
  const current = entry(response);
  if (current.callbacks && current.callbacks !== callbacks) {
    current.failed = true;
    throw new ActionApprovalError('ACTION_APPROVAL_CONFLICT');
  }
  current.callbacks = callbacks;
}
/** Register additional domain callbacks without replacing the existing WhatsApp callbacks. */
export function bindActionApprovalToolCallbacks(
  response: object,
  toolNames: readonly string[],
  callbacks: ActionApprovalCallbacks,
): void {
  const current = entry(response);
  const unique = new Set(toolNames);
  if (
    current.failed ||
    toolNames.length === 0 ||
    unique.size !== toolNames.length ||
    toolNames.some((name) => !validId(name) || whatsappActionToolNames.includes(name)) ||
    !callbacks.allowedDecisions ||
    callbacks.allowedDecisions.length === 0 ||
    callbacks.allowedDecisions.some((decision) => !['approve', 'reject', 'edit'].includes(decision))
  ) {
    current.failed = true;
    throw new ActionApprovalError('ACTION_APPROVAL_INVALID');
  }
  const registered = (current.toolCallbacks ??= new Map());
  for (const name of unique) {
    const existing = registered.get(name);
    if (existing && existing !== callbacks) {
      current.failed = true;
      throw new ActionApprovalError('ACTION_APPROVAL_CONFLICT');
    }
  }
  for (const name of unique) registered.set(name, callbacks);
}

/** Resume records a consumed decision before initializing the model and its review hooks. */
export function bindActionApprovalDecisionRecorder(
  response: object,
  toolName: string,
  recorder: ActionApprovalCallbacks['recordDecision'],
): void {
  const state = entry(response);
  const recorders = (state.decisionRecorders ??= new Map());
  if (state.failed || recorders.has(toolName)) {
    state.failed = true;
    throw new ActionApprovalError('ACTION_APPROVAL_CONFLICT');
  }
  recorders.set(toolName, recorder);
}
/** Merge request-bound native actions with ordinary hooks at admission and execution seams. */
export function mergeActionApprovalHooks(
  response: object | undefined,
  existing: readonly ResolvedToolApprovalHook[] | undefined,
  generation?: ActionApprovalGeneration,
): ResolvedToolApprovalHook[] | undefined {
  const state = response && entries.get(response);
  if (!state?.callbacks && !state?.toolCallbacks?.size) return existing ? [...existing] : undefined;
  bindGeneration(state, generation);
  const callbackTools = new Map<string, ActionApprovalCallbacks>();
  if (state.callbacks) {
    for (const name of whatsappActionToolNames) callbackTools.set(name, state.callbacks);
  }
  for (const [name, callbacks] of state.toolCallbacks ?? []) callbackTools.set(name, callbacks);
  const tools = [...callbackTools.keys()];
  const crsGateToolNames = tools.filter((name) =>
    callbackTools.get(name)?.crsGateToolNames?.includes(name),
  );
  return [
    ...(existing ?? []),
    {
      toolNames: tools,
      ...(crsGateToolNames.length > 0 && { crsGateToolNames }),
      matcher: `^(?:${tools.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})$`,
      onDenied: async (input, context) => {
        const callbacks = callbackTools.get(input.toolName);
        if (callbacks?.onDenied) return callbacks.onDenied(input, context);
        return {};
      },
      hook: async (input, signal) => {
        const callbacks = callbackTools.get(input.toolName);
        if (!callbacks) return {};
        if (state.failed) return { decision: 'deny', reason: 'ACTION_APPROVAL_CONFLICT' };
        const assessment = await callbacks.beforeReview(input, signal);
        if (assessment?.decision === 'deny') return assessment;
        const allowedDecisions =
          callbacks.allowedDecisions ??
          (input.toolName === sendTool
            ? (['approve', 'reject', 'edit'] as const)
            : (['approve', 'reject'] as const));
        if (assessment?.decision === 'allow')
          return { ...assessment, allowedDecisions: [...allowedDecisions] };
        return { ...assessment, decision: 'ask', allowedDecisions: [...allowedDecisions] };
      },
    },
  ];
}
interface DurableApprovalClaim {
  readonly userId: string;
  readonly tenantId?: string;
  readonly conversationId?: string;
  readonly streamId: string;
  readonly status: string;
  readonly createdAt: number;
  readonly lastActiveAt?: number;
  readonly providerExecutionId?: string;
  readonly pendingAction?: unknown;
  readonly pendingActionId?: string;
  readonly responseMessageId?: string;
}
/** Called only after the native resume CAS wins and live Project checks succeed. */
export async function bindConsumedActionApprovals(
  response: object,
  input: ActionApprovalScope & {
    claimWon: boolean;
    providerExecutionId: string;
    pendingAction: Agents.PendingAction;
    decisions: ToolApprovalDecisionMap;
  },
  readClaim: () => Promise<DurableApprovalClaim | null>,
): Promise<void> {
  const payload = input.pendingAction.payload;
  if (payload?.type !== 'tool_approval') return;
  const state = entry(response);
  const registeredNames = new Set([
    ...whatsappActionToolNames,
    ...((state.toolCallbacks && [...state.toolCallbacks.keys()]) ?? []),
    ...(state.decisionRecorders?.keys() ?? []),
    privateEmailSendActionToolName,
  ]);
  const requests = payload.action_requests.filter((request) => registeredNames.has(request.name));
  if (requests.length === 0) return;
  try {
    if (state.failed || state.binding) throw new ActionApprovalError('ACTION_APPROVAL_CONFLICT');
    state.binding = true;
    const recorderFor = (name: string) =>
      state.decisionRecorders?.get(name) ??
      state.toolCallbacks?.get(name)?.recordDecision ??
      (whatsappActionToolNames.includes(name) ? state.callbacks?.recordDecision : undefined);
    if (requests.some((request) => !recorderFor(request.name)))
      throw new ActionApprovalError('ACTION_APPROVAL_RECORDER_REQUIRED');
    if (
      !input.claimWon ||
      !epoch(input.runEpoch) ||
      (input.tenantId !== undefined && (!validId(input.tenantId) || input.tenantId === 'system')) ||
      (input.generationTenantId !== undefined &&
        (!validId(input.generationTenantId) || input.generationTenantId === 'system')) ||
      ![
        input.userId,
        input.conversationId,
        input.providerExecutionId,
        input.assistantMessageId,
        input.pendingAction.actionId,
      ].every(validId) ||
      input.pendingAction.streamId !== input.conversationId ||
      input.pendingAction.conversationId !== input.conversationId ||
      input.pendingAction.responseMessageId !== input.assistantMessageId ||
      !epoch(input.pendingAction.createdAt) ||
      input.pendingAction.createdAt < input.runEpoch
    )
      throw new ActionApprovalError('ACTION_APPROVAL_INVALID');
    bindGeneration(state, input);
    const claim = await readClaim();
    if (state.failed) throw new ActionApprovalError('ACTION_APPROVAL_CONFLICT');
    if (
      !claim ||
      claim.userId !== input.userId ||
      claim.tenantId !== input.generationTenantId ||
      claim.streamId !== input.conversationId ||
      claim.conversationId !== input.conversationId ||
      claim.status !== 'running' ||
      claim.createdAt !== input.runEpoch ||
      claim.providerExecutionId !== input.providerExecutionId ||
      claim.pendingAction != null ||
      claim.pendingActionId != null ||
      claim.responseMessageId !== input.assistantMessageId ||
      !epoch(claim.lastActiveAt) ||
      claim.lastActiveAt < input.pendingAction.createdAt
    )
      throw new ActionApprovalError('ACTION_APPROVAL_CLAIM_INVALID');
    const allCallIds = payload.action_requests.map((request) => request.tool_call_id);
    if (
      allCallIds.some((id) => !validId(id)) ||
      new Set(allCallIds).size !== allCallIds.length ||
      Object.keys(input.decisions).some((id) => !allCallIds.includes(id))
    )
      throw new ActionApprovalError('ACTION_APPROVAL_INVALID');
    const receipts = new Map<string, ActionApprovalReceipt>();
    for (const request of requests) {
      const review = payload.review_configs.filter(
        (item) => item.tool_call_id === request.tool_call_id,
      );
      const decision = input.decisions[request.tool_call_id];
      if (
        !request.arguments ||
        typeof request.arguments !== 'object' ||
        Array.isArray(request.arguments) ||
        !validId(request.tool_call_id) ||
        receipts.has(request.tool_call_id) ||
        review.length !== 1 ||
        review[0].action_name !== request.name ||
        !decision ||
        (decision.type !== 'approve' && decision.type !== 'reject' && decision.type !== 'edit') ||
        !review[0].allowed_decisions.includes(decision.type)
      )
        throw new ActionApprovalError('ACTION_APPROVAL_INVALID');
      const proposedArgumentsDigest = digestActionApprovalArguments(request.arguments);
      const hasPhoto = request.name === sendTool && request.arguments.imageFileId !== undefined;
      let finalArguments: Readonly<WhatsAppSendAction> | undefined;
      let emailOriginalText: ActionApprovalReceipt['emailOriginalText'];
      let emailEditedArguments: ActionApprovalReceipt['emailEditedArguments'];
      let humanEditedText: boolean | undefined;
      if (decision.type === 'approve' && hasPhoto)
        throw new ActionApprovalError('ACTION_APPROVAL_INVALID');
      if (decision.type === 'edit' && request.name === privateEmailSendActionToolName) {
        const updated = decision.updatedInput;
        if (!updated || typeof updated !== 'object' || Array.isArray(updated))
          throw new ActionApprovalError('ACTION_APPROVAL_INVALID');
        const proposed = privateEmailSendInputSchema.safeParse(request.arguments);
        const edited = privateEmailSendInputSchema.safeParse(updated);
        if (!proposed.success || !edited.success)
          throw new ActionApprovalError('ACTION_APPROVAL_INVALID');
        const { to, cc, bcc, subject, text, ...scope } = edited.data;
        const {
          to: originalTo,
          cc: originalCc,
          bcc: originalBcc,
          subject: originalSubject,
          text: originalText,
          ...originalScope
        } = proposed.data;
        if (digestActionApprovalArguments(scope) !== digestActionApprovalArguments(originalScope))
          throw new ActionApprovalError('ACTION_APPROVAL_CONFLICT');
        emailOriginalText = Object.freeze({
          to: originalTo,
          cc: originalCc,
          bcc: originalBcc,
          subject: originalSubject,
          text: originalText,
        });
        emailEditedArguments = Object.freeze({ ...originalScope, to, cc, bcc, subject, text });
      } else if (decision.type === 'edit') {
        if (request.name !== sendTool) throw new ActionApprovalError('ACTION_APPROVAL_INVALID');
        const photoReviewed =
          (decision as typeof decision & { photoReviewed?: unknown }).photoReviewed === true;
        if (hasPhoto && !photoReviewed) throw new ActionApprovalError('ACTION_APPROVAL_INVALID');
        digestActionApprovalArguments(decision.updatedInput);
        const parsed = whatsappSendActionSchema.safeParse(decision.updatedInput);
        if (!parsed.success) throw new ActionApprovalError('ACTION_APPROVAL_INVALID');
        const { text: proposedText, ...proposedScope } = request.arguments;
        const { text: finalText, ...finalScope } = parsed.data;
        if (
          typeof proposedText !== 'string' ||
          digestActionApprovalArguments(proposedScope) !== digestActionApprovalArguments(finalScope)
        )
          throw new ActionApprovalError('ACTION_APPROVAL_CONFLICT');
        finalArguments = Object.freeze({ ...finalScope, text: finalText });
        humanEditedText = finalText !== proposedText;
      }
      receipts.set(
        request.tool_call_id,
        Object.freeze({
          ...(input.tenantId !== undefined ? { tenantId: input.tenantId } : {}),
          ...(input.generationTenantId !== undefined
            ? { generationTenantId: input.generationTenantId }
            : {}),
          userId: input.userId,
          conversationId: input.conversationId,
          runEpoch: input.runEpoch,
          assistantMessageId: input.assistantMessageId,
          actionId: input.pendingAction.actionId,
          toolCallId: request.tool_call_id,
          toolName: request.name,
          argumentsDigest:
            (finalArguments ?? emailEditedArguments)
              ? digestActionApprovalArguments(finalArguments ?? emailEditedArguments)
              : proposedArgumentsDigest,
          proposedArgumentsDigest,
          ...(finalArguments ? { finalArguments } : {}),
          ...(emailEditedArguments ? { emailEditedArguments, emailOriginalText } : {}),
          ...(humanEditedText !== undefined ? { humanEditedText } : {}),
          decision: decision.type,
          claimReference: input.providerExecutionId,
          recordedAt: new Date(claim.lastActiveAt).toISOString(),
        }),
      );
    }
    const fingerprint = digestActionApprovalArguments([...receipts.values()]);
    if (state.fingerprint) {
      if (state.fingerprint !== fingerprint)
        throw new ActionApprovalError('ACTION_APPROVAL_CONFLICT');
      return;
    }
    for (const receipt of receipts.values()) {
      const recorder = recorderFor(receipt.toolName);
      if (!recorder) throw new ActionApprovalError('ACTION_APPROVAL_RECORDER_REQUIRED');
      await recorder(receipt);
    }
    if (state.failed) throw new ActionApprovalError('ACTION_APPROVAL_CONFLICT');
    state.fingerprint = fingerprint;
    state.receipts = receipts;
  } catch (error) {
    state.failed = true;
    throw error;
  } finally {
    state.binding = false;
  }
}
/** Read authority only; the existing durable send ledger still owns dispatch/idempotency. */
export function resolveActionApproval(
  response: object,
  input: ActionApprovalScope & { toolCallId: string; toolName: string; arguments: unknown },
): ActionApprovalReceipt {
  return resolveReceipt(response, input, false);
}
/** Review replay may read rejected receipts and the original proposal; execution uses resolveActionApproval. */
export function resolveActionApprovalForReview(
  response: object,
  input: ActionApprovalScope & { toolCallId: string; toolName: string; arguments: unknown },
): ActionApprovalReceipt {
  return resolveReceipt(response, input, true);
}
function resolveReceipt(
  response: object,
  input: ActionApprovalScope & { toolCallId: string; toolName: string; arguments: unknown },
  reviewing: boolean,
): ActionApprovalReceipt {
  const state = entries.get(response);
  if (state?.failed) throw new ActionApprovalError('ACTION_APPROVAL_CONFLICT');
  const receipt = state?.receipts?.get(input.toolCallId);
  if (!receipt) throw new ActionApprovalError('ACTION_APPROVAL_REQUIRED');
  const argumentsDigest = digestActionApprovalArguments(input.arguments);
  if (
    receipt.tenantId !== input.tenantId ||
    receipt.generationTenantId !== input.generationTenantId ||
    receipt.userId !== input.userId ||
    receipt.conversationId !== input.conversationId ||
    receipt.runEpoch !== input.runEpoch ||
    receipt.assistantMessageId !== input.assistantMessageId ||
    receipt.toolName !== input.toolName ||
    (receipt.argumentsDigest !== argumentsDigest &&
      (!reviewing || receipt.proposedArgumentsDigest !== argumentsDigest))
  )
    throw new ActionApprovalError('ACTION_APPROVAL_CONFLICT');
  if (!reviewing && receipt.decision === 'reject')
    throw new ActionApprovalError('ACTION_APPROVAL_REJECTED');
  return receipt;
}

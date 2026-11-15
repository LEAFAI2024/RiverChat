import { z } from 'zod';
import { createHash } from 'node:crypto';
import { WorkHandoffConflictError } from '@librechat/data-schemas';
import type {
  LeafSentHandoffTransitionResult,
  LeafCancelSentHandoffResult,
  LeafReceivedHandoffsPage,
  LeafAdministrativeHandoffsPage,
  LeafReassignSentHandoffResult,
  LeafSentHandoffDetail,
  LeafSentHandoffResult,
} from 'librechat-data-provider';
import type {
  WorkHandoffDraftMethods,
  WorkHandoffMethods,
  WorkHandoffDraftRecord,
  WorkHandoffRecord,
} from '@librechat/data-schemas';
import type {
  WorkOrderDetailResponse,
  WorkOrderUsersResponse,
  LeafEligibleRecipients,
} from 'librechat-data-provider';
import type { AuthContext } from '../foundation/types';
import { FoundationError } from '../foundation/types';

const objectId = z.string().regex(/^[a-f\d]{24}$/);
const positiveId = z
  .string()
  .regex(/^[1-9]\d*$/)
  .refine((value) => Number.isSafeInteger(Number(value)));
const agentId = z.string().min(1).max(256).regex(/^\S+$/);
const createInput = z
  .object({
    id: z.string().uuid(),
    recipientUserId: objectId,
    senderAgentId: agentId,
    recipientAgentId: agentId,
    groupId: positiveId,
    workOrderId: positiveId,
    instruction: z.string().trim().min(1).max(8000),
  })
  .strict();
const draftInput = z
  .object({
    id: z.string().uuid(),
    handoffId: z.string().uuid(),
    revision: z.number().int().nonnegative().safe(),
    claimToken: z.string().uuid(),
    content: z
      .string()
      .max(16000)
      .refine((value) => value.trim().length > 0),
  })
  .strict();

export interface WorkHandoffServiceDependencies {
  store: Pick<
    WorkHandoffMethods,
    | 'createWorkHandoff'
    | 'getReceivedWorkHandoff'
    | 'listReceivedWorkHandoffs'
    | 'listSentWorkHandoffs'
    | 'listAdministrativeWorkHandoffs'
    | 'getSentWorkHandoff'
    | 'getScopedWorkHandoff'
    | 'claimWorkHandoff'
    | 'cancelWorkHandoff'
    | 'pauseWorkHandoff'
    | 'resumeWorkHandoff'
    | 'revisePendingWorkHandoff'
    | 'reassignPendingWorkHandoff'
    | 'updateWorkHandoff'
  >;
  drafts: Pick<
    WorkHandoffDraftMethods,
    'saveWorkHandoffDraft' | 'verifyWorkHandoffDraft' | 'getSentWorkHandoffResult'
  >;
  workOrders: {
    get: (
      owner: AuthContext,
      groupId: string,
      workOrderId: string,
    ) => Promise<WorkOrderDetailResponse>;
    users?: (owner: AuthContext, groupId: string) => Promise<WorkOrderUsersResponse>;
  };
  recipientBindings?: (
    tenantId: string,
    groupId: string,
    leafUserIds: string[],
  ) => Promise<Array<{ leafUserId: string; riverUserId: string }>>;
  findRecipient: (
    tenantId: string,
    userId: string,
  ) => Promise<{ tenantId?: string; provider: string; leafUserId?: string } | null>;
  canUseAgent: (actor: { tenantId: string; userId: string }, agentId: string) => Promise<boolean>;
  canReceiveWork: (
    recipient: { tenantId: string; userId: string },
    groupId: string,
    workOrderId: string,
  ) => Promise<boolean>;
  leaseMs: number;
}

/** Work Order content is authoritative; observation time is not a source revision. */
function sourceVersion(detail: WorkOrderDetailResponse): string {
  if (detail.completeness !== 'full' || !detail.order) {
    throw new FoundationError('WORK_HANDOFF_SOURCE_UNAVAILABLE');
  }
  return createHash('sha256').update(JSON.stringify(detail.order)).digest('hex');
}

function matchesRequest(record: WorkHandoffRecord, input: z.infer<typeof createInput>): boolean {
  return (
    record.recipientUserId === input.recipientUserId &&
    record.senderAgentId === input.senderAgentId &&
    record.recipientAgentId === input.recipientAgentId &&
    record.groupId === input.groupId &&
    record.workOrderId === input.workOrderId &&
    record.instruction === input.instruction
  );
}

function senderDetail(record: WorkHandoffRecord): LeafSentHandoffDetail {
  if (!record.workOrderId) throw new FoundationError('WORK_HANDOFF_SOURCE_UNAVAILABLE');
  return {
    id: record.id,
    revision: record.revision,
    senderUserId: record.senderUserId,
    recipientUserId: record.recipientUserId,
    groupId: record.groupId,
    workOrderId: record.workOrderId,
    status: record.status,
    instruction: record.instruction,
    ...(record.status === 'waiting' && record.waitingReason
      ? { waitingReason: record.waitingReason }
      : {}),
  };
}

export class WorkHandoffService {
  constructor(private readonly deps: WorkHandoffServiceDependencies) {
    if (!Number.isSafeInteger(deps.leaseMs) || deps.leaseMs < 1000) {
      throw new Error('INVALID_WORK_HANDOFF_LEASE');
    }
  }

  async listReceived(
    recipient: AuthContext,
    groupId: string,
    cursor?: string,
  ): Promise<LeafReceivedHandoffsPage> {
    if (!positiveId.safeParse(groupId).success) {
      throw new FoundationError('INVALID_WORK_HANDOFF_GROUP');
    }
    if (cursor !== undefined && !objectId.safeParse(cursor).success) {
      throw new FoundationError('INVALID_WORK_HANDOFF_CURSOR');
    }
    const actor = { tenantId: recipient.tenantId, userId: recipient.riverUserId };
    const page = await this.deps.store.listReceivedWorkHandoffs({
      recipient: actor,
      groupId,
      cursor,
      workOrderOnly: true,
    });
    const records = await Promise.all(
      page.records.map(async (record) => {
        const workOrderId = record.workOrderId;
        if (
          record.groupId !== groupId ||
          !workOrderId ||
          !positiveId.safeParse(workOrderId).success
        ) {
          throw new FoundationError('WORK_HANDOFF_RECORD_INVALID');
        }
        const [canUseAgent, canReceiveWork] = await Promise.all([
          this.deps.canUseAgent(actor, record.recipientAgentId),
          this.deps.canReceiveWork(actor, record.groupId, workOrderId),
        ]);
        if (!canUseAgent || !canReceiveWork) return null;
        return {
          id: record.id,
          revision: record.revision,
          groupId: record.groupId,
          workOrderId,
          status: record.status,
          updatedAt: record.updatedAt.toISOString(),
        };
      }),
    );
    return {
      records: records.filter((record): record is NonNullable<typeof record> => record !== null),
      nextCursor: page.nextCursor,
    };
  }

  async listSent(
    sender: AuthContext,
    groupId: string,
    cursor?: string,
  ): Promise<LeafReceivedHandoffsPage> {
    if (!positiveId.safeParse(groupId).success) {
      throw new FoundationError('INVALID_WORK_HANDOFF_GROUP');
    }
    if (cursor !== undefined && !objectId.safeParse(cursor).success) {
      throw new FoundationError('INVALID_WORK_HANDOFF_CURSOR');
    }
    const actor = { tenantId: sender.tenantId, userId: sender.riverUserId };
    const page = await this.deps.store.listSentWorkHandoffs({
      sender: actor,
      groupId,
      cursor,
      workOrderOnly: true,
    });
    const records = await Promise.all(
      page.records.map(async (record) => {
        const workOrderId = record.workOrderId;
        if (
          record.groupId !== groupId ||
          !workOrderId ||
          !positiveId.safeParse(workOrderId).success
        ) {
          throw new FoundationError('WORK_HANDOFF_RECORD_INVALID');
        }
        const [canUseAgent, canReceiveWork] = await Promise.all([
          this.deps.canUseAgent(actor, record.senderAgentId),
          this.deps.canReceiveWork(actor, record.groupId, workOrderId),
        ]);
        if (!canUseAgent || !canReceiveWork) return null;
        return {
          id: record.id,
          revision: record.revision,
          groupId: record.groupId,
          workOrderId,
          status: record.status,
          updatedAt: record.updatedAt.toISOString(),
        };
      }),
    );
    return {
      records: records.filter((record): record is NonNullable<typeof record> => record !== null),
      nextCursor: page.nextCursor,
    };
  }

  async eligibleRecipients(
    sender: AuthContext,
    groupId: string,
    workOrderId: string,
    recipientAgentId: string,
  ): Promise<LeafEligibleRecipients> {
    if (
      !positiveId.safeParse(groupId).success ||
      !positiveId.safeParse(workOrderId).success ||
      !agentId.safeParse(recipientAgentId).success
    )
      throw new FoundationError('INVALID_RECIPIENT_SCOPE');
    const bindings = this.deps.recipientBindings;
    const users = this.deps.workOrders.users;
    if (!bindings || !users)
      throw new FoundationError('WORK_HANDOFF_RECIPIENT_DISCOVERY_UNAVAILABLE');
    const senderActor = { tenantId: sender.tenantId, userId: sender.riverUserId };
    if (!(await this.deps.canReceiveWork(senderActor, groupId, workOrderId)))
      throw new FoundationError('WORK_HANDOFF_SENDER_NOT_AUTHORIZED');
    await this.deps.workOrders.get(sender, groupId, workOrderId);
    const source = await users(sender, groupId);
    if (
      source.groupId !== groupId ||
      source.completeness !== 'source_limited' ||
      source.users.length > 200
    )
      throw new FoundationError('WORK_HANDOFF_RECIPIENT_SOURCE_INVALID');
    const bySource = new Map(source.users.map((user) => [String(user.id), user]));
    if (bySource.size !== source.users.length)
      throw new FoundationError('WORK_HANDOFF_RECIPIENT_SOURCE_INVALID');
    const bound = await bindings(sender.tenantId, groupId, [...bySource.keys()]);
    const recipients: LeafEligibleRecipients['recipients'] = [];
    const seenRiver = new Set<string>();
    const seenLeaf = new Set<string>();
    for (const binding of bound) {
      if (
        !bySource.has(binding.leafUserId) ||
        !objectId.safeParse(binding.riverUserId).success ||
        seenRiver.has(binding.riverUserId) ||
        seenLeaf.has(binding.leafUserId)
      )
        throw new FoundationError('WORK_HANDOFF_RECIPIENT_BINDING_INVALID');
      seenRiver.add(binding.riverUserId);
      seenLeaf.add(binding.leafUserId);
      if (binding.riverUserId === sender.riverUserId) continue;
      const recipient = await this.deps.findRecipient(sender.tenantId, binding.riverUserId);
      if (
        !recipient ||
        recipient.provider !== 'leaf' ||
        recipient.tenantId !== sender.tenantId ||
        recipient.leafUserId !== binding.leafUserId
      )
        continue;
      const actor = { tenantId: sender.tenantId, userId: binding.riverUserId };
      if (!(await this.deps.canUseAgent(actor, recipientAgentId))) continue;
      if (!(await this.deps.canReceiveWork(actor, groupId, workOrderId))) continue;
      recipients.push({
        userId: binding.riverUserId,
        leafUserId: binding.leafUserId,
        name: bySource.get(binding.leafUserId)!.name,
      });
    }
    return {
      groupId,
      workOrderId,
      recipientAgentId,
      completeness: 'source_limited',
      limit: 200,
      recipients,
    };
  }

  async create(sender: AuthContext, body: unknown): Promise<WorkHandoffRecord> {
    const parsed = createInput.safeParse(body);
    if (!parsed.success) throw new FoundationError('INVALID_WORK_HANDOFF_INPUT');
    const input = parsed.data;
    if (sender.riverUserId === input.recipientUserId)
      throw new FoundationError('WORK_HANDOFF_SAME_USER');
    const recipient = await this.deps.findRecipient(sender.tenantId, input.recipientUserId);
    if (!recipient || recipient.provider !== 'leaf' || recipient.tenantId !== sender.tenantId) {
      throw new FoundationError('WORK_HANDOFF_RECIPIENT_NOT_AVAILABLE');
    }
    if (
      !(await this.deps.canUseAgent(
        { tenantId: sender.tenantId, userId: sender.riverUserId },
        input.senderAgentId,
      )) ||
      !(await this.deps.canUseAgent(
        { tenantId: sender.tenantId, userId: input.recipientUserId },
        input.recipientAgentId,
      ))
    ) {
      throw new FoundationError('WORK_HANDOFF_AGENT_NOT_AUTHORIZED');
    }
    if (
      !(await this.deps.canReceiveWork(
        { tenantId: sender.tenantId, userId: input.recipientUserId },
        input.groupId,
        input.workOrderId,
      ))
    )
      throw new FoundationError('WORK_HANDOFF_RECIPIENT_NOT_AUTHORIZED');
    const actor = { tenantId: sender.tenantId, userId: sender.riverUserId };
    const existing = await this.deps.store.getSentWorkHandoff({ sender: actor, id: input.id });
    if (existing) {
      if (!matchesRequest(existing, input)) throw new FoundationError('WORK_HANDOFF_CONFLICT');
      await this.deps.workOrders.get(sender, input.groupId, input.workOrderId);
      return existing;
    }
    const detail = await this.deps.workOrders.get(sender, input.groupId, input.workOrderId);
    try {
      return await this.deps.store.createWorkHandoff({
        sender: actor,
        input: { ...input, sourceVersion: sourceVersion(detail) },
      });
    } catch (error) {
      if (!(error instanceof WorkHandoffConflictError)) throw error;
      const concurrent = await this.deps.store.getSentWorkHandoff({ sender: actor, id: input.id });
      if (!concurrent || !matchesRequest(concurrent, input))
        throw new FoundationError('WORK_HANDOFF_CONFLICT');
      await this.deps.workOrders.get(sender, input.groupId, input.workOrderId);
      return concurrent;
    }
  }

  private async readAuthorized(recipient: AuthContext, id: string) {
    if (!z.string().uuid().safeParse(id).success)
      throw new FoundationError('INVALID_WORK_HANDOFF_ID');
    const record = await this.deps.store.getReceivedWorkHandoff({
      recipient: { tenantId: recipient.tenantId, userId: recipient.riverUserId },
      id,
    });
    if (!record) throw new FoundationError('WORK_HANDOFF_NOT_FOUND');
    if (!record.workOrderId) throw new FoundationError('WORK_HANDOFF_SOURCE_UNAVAILABLE');
    if (
      !(await this.deps.canUseAgent(
        { tenantId: recipient.tenantId, userId: recipient.riverUserId },
        record.recipientAgentId,
      ))
    )
      throw new FoundationError('WORK_HANDOFF_AGENT_NOT_AUTHORIZED');
    const detail = await this.deps.workOrders.get(recipient, record.groupId, record.workOrderId);
    return { record, detail };
  }

  async read(recipient: AuthContext, id: string): Promise<WorkHandoffRecord> {
    return (await this.readAuthorized(recipient, id)).record;
  }

  /** The caller must supply admin authorization, an admin-scoped source reader and durable audit. */
  async readAdministrative(
    actor: AuthContext,
    scope: { id: string; groupId: string; workOrderId: string },
    controls: {
      authorize: (actor: AuthContext, groupId: string, workOrderId: string) => Promise<boolean>;
      readSource: (
        actor: AuthContext,
        groupId: string,
        workOrderId: string,
      ) => Promise<{ tenantId: string; detail: WorkOrderDetailResponse }>;
      audit: (event: {
        tenantId: string;
        actorUserId: string;
        handoffId: string;
        groupId: string;
        workOrderId: string;
        senderUserId: string;
        recipientUserId: string;
      }) => Promise<void>;
    },
  ): Promise<WorkHandoffRecord> {
    if (
      !z.string().uuid().safeParse(scope.id).success ||
      !positiveId.safeParse(scope.groupId).success ||
      !positiveId.safeParse(scope.workOrderId).success
    ) {
      throw new FoundationError('INVALID_WORK_HANDOFF_SCOPE');
    }
    if (!(await controls.authorize(actor, scope.groupId, scope.workOrderId))) {
      throw new FoundationError('WORK_HANDOFF_NOT_FOUND');
    }
    const source = await controls.readSource(actor, scope.groupId, scope.workOrderId);
    if (
      source.tenantId !== actor.tenantId ||
      source.detail.completeness !== 'full' ||
      source.detail.groupId !== scope.groupId ||
      !source.detail.order ||
      String(source.detail.order.id) !== scope.workOrderId ||
      String(source.detail.order.groupId) !== scope.groupId
    ) {
      throw new FoundationError('WORK_HANDOFF_SOURCE_UNAVAILABLE');
    }
    const record = await this.deps.store.getScopedWorkHandoff({
      actor: { tenantId: actor.tenantId, userId: actor.riverUserId },
      ...scope,
    });
    if (
      !record ||
      record.id !== scope.id ||
      record.groupId !== scope.groupId ||
      record.workOrderId !== scope.workOrderId
    ) {
      throw new FoundationError('WORK_HANDOFF_NOT_FOUND');
    }
    await controls.audit({
      tenantId: actor.tenantId,
      actorUserId: actor.riverUserId,
      handoffId: scope.id,
      groupId: scope.groupId,
      workOrderId: scope.workOrderId,
      senderUserId: record.senderUserId,
      recipientUserId: record.recipientUserId,
    });
    return record;
  }

  /** An admin list contains metadata only and must be durably audited before release. */
  async listAdministrative(
    actor: AuthContext,
    scope: { groupId?: string; cursor?: string },
    controls: {
      authorize: (actor: AuthContext) => Promise<boolean>;
      audit: (event: {
        tenantId: string;
        actorUserId: string;
        groupId?: string;
        resultCount: number;
        handoffIds: string[];
      }) => Promise<void>;
    },
  ): Promise<LeafAdministrativeHandoffsPage> {
    if (scope.groupId !== undefined && !positiveId.safeParse(scope.groupId).success) {
      throw new FoundationError('INVALID_WORK_HANDOFF_GROUP');
    }
    if (scope.cursor !== undefined && !objectId.safeParse(scope.cursor).success) {
      throw new FoundationError('INVALID_WORK_HANDOFF_CURSOR');
    }
    if (!(await controls.authorize(actor))) throw new FoundationError('WORK_HANDOFF_NOT_FOUND');
    const page = await this.deps.store.listAdministrativeWorkHandoffs({
      actor: { tenantId: actor.tenantId, userId: actor.riverUserId },
      ...scope,
    });
    if (
      page.records.length > 50 ||
      (page.nextCursor !== undefined && !objectId.safeParse(page.nextCursor).success)
    ) {
      throw new FoundationError('WORK_HANDOFF_RECORD_INVALID');
    }
    const records = page.records.map((record) => {
      if (
        !z.string().uuid().safeParse(record.id).success ||
        !objectId.safeParse(record.senderUserId).success ||
        !objectId.safeParse(record.recipientUserId).success ||
        !positiveId.safeParse(record.groupId).success ||
        !record.workOrderId ||
        !positiveId.safeParse(record.workOrderId).success
      ) {
        throw new FoundationError('WORK_HANDOFF_RECORD_INVALID');
      }
      return {
        id: record.id,
        revision: record.revision,
        senderUserId: record.senderUserId,
        recipientUserId: record.recipientUserId,
        groupId: record.groupId,
        workOrderId: record.workOrderId,
        status: record.status,
        createdAt: record.createdAt.toISOString(),
        updatedAt: record.updatedAt.toISOString(),
      };
    });
    await controls.audit({
      tenantId: actor.tenantId,
      actorUserId: actor.riverUserId,
      groupId: scope.groupId,
      resultCount: records.length,
      handoffIds: records.map(({ id }) => id),
    });
    return { records, ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}) };
  }

  async claim(
    recipient: AuthContext,
    id: string,
    revision: number,
  ): Promise<Awaited<ReturnType<WorkHandoffMethods['claimWorkHandoff']>>> {
    if (!Number.isSafeInteger(revision) || revision < 0)
      throw new FoundationError('INVALID_WORK_HANDOFF_REVISION');
    const { record, detail } = await this.readAuthorized(recipient, id);
    if (sourceVersion(detail) !== record.sourceVersion)
      throw new FoundationError('WORK_HANDOFF_SOURCE_CHANGED');
    return this.deps.store.claimWorkHandoff({
      recipient: { tenantId: recipient.tenantId, userId: recipient.riverUserId },
      id,
      revision,
      leaseMs: this.deps.leaseMs,
    });
  }

  async saveDraft(recipient: AuthContext, body: unknown): Promise<WorkHandoffDraftRecord> {
    const parsed = draftInput.safeParse(body);
    if (!parsed.success) throw new FoundationError('INVALID_WORK_HANDOFF_DRAFT');
    const input = parsed.data;
    const { record, detail } = await this.readAuthorized(recipient, input.handoffId);
    if (sourceVersion(detail) !== record.sourceVersion)
      throw new FoundationError('WORK_HANDOFF_SOURCE_CHANGED');
    return this.deps.drafts.saveWorkHandoffDraft({
      recipient: { tenantId: recipient.tenantId, userId: recipient.riverUserId },
      input,
    });
  }

  /** A saved work product, not a claimed external send, is required for completion. */
  async complete(
    recipient: AuthContext,
    id: string,
    revision: number,
    claimToken: string,
    resultRef: unknown,
  ): Promise<Awaited<ReturnType<WorkHandoffMethods['updateWorkHandoff']>>> {
    if (
      !Number.isSafeInteger(revision) ||
      revision < 0 ||
      !z.string().uuid().safeParse(claimToken).success ||
      typeof resultRef !== 'string' ||
      !resultRef.startsWith('draft:') ||
      !z.string().uuid().safeParse(resultRef.slice(6)).success
    ) {
      throw new FoundationError('INVALID_WORK_HANDOFF_COMPLETION');
    }
    const { record, detail } = await this.readAuthorized(recipient, id);
    if (record.status !== 'running' || record.revision !== revision)
      throw new FoundationError('WORK_HANDOFF_CLAIM_NOT_CURRENT');
    if (sourceVersion(detail) !== record.sourceVersion)
      throw new FoundationError('WORK_HANDOFF_SOURCE_CHANGED');
    const actor = { tenantId: recipient.tenantId, userId: recipient.riverUserId };
    if (
      (await this.deps.drafts.verifyWorkHandoffDraft({
        recipient: actor,
        handoff: record,
        resultRef,
      })) !== true
    )
      throw new FoundationError('WORK_HANDOFF_RESULT_UNVERIFIED');
    const refreshed = await this.readAuthorized(recipient, id);
    if (sourceVersion(refreshed.detail) !== record.sourceVersion)
      throw new FoundationError('WORK_HANDOFF_SOURCE_CHANGED');
    return this.deps.store.updateWorkHandoff({
      recipient: actor,
      id,
      revision,
      claimToken,
      to: 'completed',
      resultRef,
    });
  }

  async cancel(
    sender: AuthContext,
    id: string,
    revision: number,
  ): Promise<LeafCancelSentHandoffResult | { status: 'not_found' | 'conflict' }> {
    if (!z.string().uuid().safeParse(id).success || !Number.isSafeInteger(revision) || revision < 0)
      throw new FoundationError('INVALID_WORK_HANDOFF_CANCELLATION');
    const actor = { tenantId: sender.tenantId, userId: sender.riverUserId };
    const record = await this.deps.store.getSentWorkHandoff({ sender: actor, id });
    if (!record) throw new FoundationError('WORK_HANDOFF_NOT_FOUND');
    if (!record.workOrderId) throw new FoundationError('WORK_HANDOFF_SOURCE_UNAVAILABLE');
    if (!(await this.deps.canUseAgent(actor, record.senderAgentId))) {
      throw new FoundationError('WORK_HANDOFF_AGENT_NOT_AUTHORIZED');
    }
    if (!(await this.deps.canReceiveWork(actor, record.groupId, record.workOrderId))) {
      throw new FoundationError('WORK_HANDOFF_SENDER_NOT_AUTHORIZED');
    }
    await this.deps.workOrders.get(sender, record.groupId, record.workOrderId);
    const result = await this.deps.store.cancelWorkHandoff({
      sender: actor,
      id,
      revision,
    });
    if (result.status !== 'updated') return result;
    if (
      !result.record.workOrderId ||
      (result.record.status !== 'cancelled' && result.record.status !== 'cancel_requested')
    )
      throw new FoundationError('WORK_HANDOFF_RECORD_INVALID');
    return {
      status: 'updated',
      record: {
        id: result.record.id,
        revision: result.record.revision,
        senderUserId: result.record.senderUserId,
        groupId: result.record.groupId,
        workOrderId: result.record.workOrderId,
        status: result.record.status,
      },
    };
  }

  /** Only unclaimed work can be safely paused; a running lease must be handled separately. */
  async pause(
    sender: AuthContext,
    id: string,
    revision: number,
  ): Promise<LeafSentHandoffTransitionResult | { status: 'not_found' | 'conflict' }> {
    if (!Number.isSafeInteger(revision) || revision < 0)
      throw new FoundationError('INVALID_WORK_HANDOFF_REVISION');
    await this.readSentAuthorized(sender, id);
    const result = await this.deps.store.pauseWorkHandoff({
      sender: { tenantId: sender.tenantId, userId: sender.riverUserId },
      id,
      revision,
    });
    return result.status === 'updated'
      ? { status: 'updated' as const, record: senderDetail(result.record) }
      : result;
  }

  async resume(
    sender: AuthContext,
    id: string,
    revision: number,
  ): Promise<LeafSentHandoffTransitionResult | { status: 'not_found' | 'conflict' }> {
    if (!Number.isSafeInteger(revision) || revision < 0)
      throw new FoundationError('INVALID_WORK_HANDOFF_REVISION');
    await this.readSentAuthorized(sender, id);
    const result = await this.deps.store.resumeWorkHandoff({
      sender: { tenantId: sender.tenantId, userId: sender.riverUserId },
      id,
      revision,
    });
    return result.status === 'updated'
      ? { status: 'updated' as const, record: senderDetail(result.record) }
      : result;
  }

  private async readSentAuthorized(sender: AuthContext, id: string) {
    if (!z.string().uuid().safeParse(id).success)
      throw new FoundationError('INVALID_WORK_HANDOFF_ID');
    const actor = { tenantId: sender.tenantId, userId: sender.riverUserId };
    const record = await this.deps.store.getSentWorkHandoff({ sender: actor, id });
    if (!record) throw new FoundationError('WORK_HANDOFF_NOT_FOUND');
    if (!record.workOrderId) throw new FoundationError('WORK_HANDOFF_SOURCE_UNAVAILABLE');
    if (!(await this.deps.canUseAgent(actor, record.senderAgentId)))
      throw new FoundationError('WORK_HANDOFF_AGENT_NOT_AUTHORIZED');
    if (!(await this.deps.canReceiveWork(actor, record.groupId, record.workOrderId)))
      throw new FoundationError('WORK_HANDOFF_SENDER_NOT_AUTHORIZED');
    const detail = await this.deps.workOrders.get(sender, record.groupId, record.workOrderId);
    return { record, detail };
  }

  async readSent(sender: AuthContext, id: string): Promise<LeafSentHandoffDetail> {
    return senderDetail((await this.readSentAuthorized(sender, id)).record);
  }

  async eligibleForSent(sender: AuthContext, id: string): Promise<LeafEligibleRecipients> {
    const { record, detail } = await this.readSentAuthorized(sender, id);
    if (record.status !== 'pending') throw new FoundationError('WORK_HANDOFF_CONFLICT');
    if (sourceVersion(detail) !== record.sourceVersion)
      throw new FoundationError('WORK_HANDOFF_SOURCE_CHANGED');
    const page = await this.eligibleRecipients(
      sender,
      record.groupId,
      record.workOrderId!,
      record.recipientAgentId,
    );
    return {
      ...page,
      recipients: page.recipients.filter(
        (candidate) => candidate.userId !== record.recipientUserId,
      ),
    };
  }

  async readSentResult(sender: AuthContext, id: string): Promise<LeafSentHandoffResult> {
    const { record } = await this.readSentAuthorized(sender, id);
    if (
      record.status !== 'completed' ||
      !record.workOrderId ||
      !record.resultRef?.startsWith('draft:')
    )
      throw new FoundationError('WORK_HANDOFF_RESULT_UNAVAILABLE');
    const draft = await this.deps.drafts.getSentWorkHandoffResult({
      sender: { tenantId: sender.tenantId, userId: sender.riverUserId },
      handoffId: id,
    });
    if (!draft || record.resultRef !== `draft:${draft.id}` || !draft.content.trim())
      throw new FoundationError('WORK_HANDOFF_RESULT_UNAVAILABLE');
    return {
      handoffId: record.id,
      groupId: record.groupId,
      workOrderId: record.workOrderId,
      draftId: draft.id,
      content: draft.content,
      createdAt: draft.createdAt.toISOString(),
      deliveryState: 'unverified',
    };
  }

  async revisePending(
    sender: AuthContext,
    id: string,
    body: unknown,
  ): Promise<
    { status: 'updated'; record: LeafSentHandoffDetail } | { status: 'not_found' | 'conflict' }
  > {
    const parsed = z
      .object({
        revision: z.number().int().nonnegative().safe(),
        instruction: z.string().trim().min(1).max(8000),
      })
      .strict()
      .safeParse(body);
    if (!parsed.success) throw new FoundationError('INVALID_WORK_HANDOFF_REVISION');
    const { record, detail } = await this.readSentAuthorized(sender, id);
    if (record.status !== 'pending' || record.revision !== parsed.data.revision)
      throw new FoundationError('WORK_HANDOFF_CONFLICT');
    if (sourceVersion(detail) !== record.sourceVersion)
      throw new FoundationError('WORK_HANDOFF_SOURCE_CHANGED');
    const result = await this.deps.store.revisePendingWorkHandoff({
      sender: { tenantId: sender.tenantId, userId: sender.riverUserId },
      id,
      ...parsed.data,
    });
    return result.status === 'updated'
      ? { status: 'updated', record: senderDetail(result.record) }
      : result;
  }

  async reassignPending(
    sender: AuthContext,
    id: string,
    body: unknown,
  ): Promise<LeafReassignSentHandoffResult | { status: 'not_found' | 'conflict' }> {
    const parsed = z
      .object({
        revision: z.number().int().nonnegative().safe(),
        recipientUserId: objectId,
      })
      .strict()
      .safeParse(body);
    if (!parsed.success || !z.string().uuid().safeParse(id).success)
      throw new FoundationError('INVALID_WORK_HANDOFF_REASSIGNMENT');
    const { record, detail } = await this.readSentAuthorized(sender, id);
    if (
      record.status !== 'pending' ||
      record.revision !== parsed.data.revision ||
      !record.workOrderId ||
      record.senderUserId === parsed.data.recipientUserId ||
      record.recipientUserId === parsed.data.recipientUserId ||
      record.resultRef
    ) {
      throw new FoundationError('WORK_HANDOFF_CONFLICT');
    }
    if (sourceVersion(detail) !== record.sourceVersion)
      throw new FoundationError('WORK_HANDOFF_SOURCE_CHANGED');
    const recipient = await this.deps.findRecipient(sender.tenantId, parsed.data.recipientUserId);
    if (!recipient || recipient.provider !== 'leaf' || recipient.tenantId !== sender.tenantId)
      throw new FoundationError('WORK_HANDOFF_RECIPIENT_NOT_AVAILABLE');
    const actor = { tenantId: sender.tenantId, userId: parsed.data.recipientUserId };
    if (!(await this.deps.canUseAgent(actor, record.recipientAgentId)))
      throw new FoundationError('WORK_HANDOFF_AGENT_NOT_AUTHORIZED');
    if (!(await this.deps.canReceiveWork(actor, record.groupId, record.workOrderId)))
      throw new FoundationError('WORK_HANDOFF_RECIPIENT_NOT_AUTHORIZED');
    const eligible = await this.eligibleRecipients(
      sender,
      record.groupId,
      record.workOrderId,
      record.recipientAgentId,
    );
    if (!eligible.recipients.some((candidate) => candidate.userId === parsed.data.recipientUserId))
      throw new FoundationError('WORK_HANDOFF_RECIPIENT_NOT_AVAILABLE');
    const result = await this.deps.store.reassignPendingWorkHandoff({
      sender: { tenantId: sender.tenantId, userId: sender.riverUserId },
      id,
      revision: parsed.data.revision,
      currentRecipientUserId: record.recipientUserId,
      recipientUserId: parsed.data.recipientUserId,
      groupId: record.groupId,
      workOrderId: record.workOrderId,
    });
    if (result.status !== 'updated') return result;
    if (
      result.record.recipientUserId !== parsed.data.recipientUserId ||
      result.record.status !== 'pending' ||
      result.record.workOrderId !== record.workOrderId
    )
      throw new FoundationError('WORK_HANDOFF_RECORD_INVALID');
    return {
      status: 'updated' as const,
      record: {
        id: result.record.id,
        revision: result.record.revision,
        senderUserId: result.record.senderUserId,
        recipientUserId: result.record.recipientUserId,
        groupId: result.record.groupId,
        workOrderId: result.record.workOrderId,
        status: result.record.status,
      },
    };
  }
}

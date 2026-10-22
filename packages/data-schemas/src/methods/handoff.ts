import { randomUUID } from 'node:crypto';
import type { Model } from 'mongoose';
import type {
  IWorkHandoffDocument,
  WorkHandoffAdministrativeSummary,
  WorkHandoffRecord,
  WorkHandoffStatus,
} from '~/types/handoff';
import { createWorkHandoffModel } from '~/models/handoff';
import { createWorkHandoffDraftModel } from '~/models/handoffDraft';
import { currentTenantScope } from '~/tenant/policy';

export interface WorkHandoffActor {
  tenantId: string;
  userId: string;
}

export interface WorkHandoffInput {
  id: string;
  recipientUserId: string;
  senderAgentId: string;
  recipientAgentId: string;
  groupId: string;
  taskId?: string;
  workOrderId?: string;
  sourceVersion: string;
  instruction: string;
}

export type WorkHandoffTransition =
  { status: 'updated'; record: WorkHandoffRecord } | { status: 'not_found' | 'conflict' };

export type WorkHandoffClaim =
  | { status: 'updated'; record: WorkHandoffRecord; claimToken: string }
  | { status: 'not_found' | 'conflict' };

export interface WorkHandoffMethods {
  createWorkHandoff: (params: {
    sender: WorkHandoffActor;
    input: WorkHandoffInput;
  }) => Promise<WorkHandoffRecord>;
  listReceivedWorkHandoffs: (params: {
    recipient: WorkHandoffActor;
    cursor?: string;
    groupId?: string;
    workOrderOnly?: boolean;
  }) => Promise<{ records: WorkHandoffRecord[]; nextCursor?: string }>;
  listSentWorkHandoffs: (params: {
    sender: WorkHandoffActor;
    cursor?: string;
    groupId: string;
    workOrderOnly: true;
  }) => Promise<{ records: WorkHandoffRecord[]; nextCursor?: string }>;
  /** Storage-only tenant scope; the caller must separately authorize the administrator. */
  listAdministrativeWorkHandoffs: (params: {
    actor: WorkHandoffActor;
    cursor?: string;
    groupId?: string;
  }) => Promise<{ records: WorkHandoffAdministrativeSummary[]; nextCursor?: string }>;
  getReceivedWorkHandoff: (params: {
    recipient: WorkHandoffActor;
    id: string;
  }) => Promise<WorkHandoffRecord | null>;
  getSentWorkHandoff: (params: {
    sender: WorkHandoffActor;
    id: string;
  }) => Promise<WorkHandoffRecord | null>;
  /** For a separately authorized administrator; never infer permission from this storage lookup. */
  getScopedWorkHandoff: (params: {
    actor: WorkHandoffActor;
    id: string;
    groupId: string;
    workOrderId: string;
  }) => Promise<WorkHandoffRecord | null>;
  claimWorkHandoff: (params: {
    recipient: WorkHandoffActor;
    id: string;
    revision: number;
    leaseMs: number;
  }) => Promise<WorkHandoffClaim>;
  renewWorkHandoffClaim: (params: {
    recipient: WorkHandoffActor;
    id: string;
    revision: number;
    claimToken: string;
    leaseMs: number;
  }) => Promise<WorkHandoffTransition>;
  cancelWorkHandoff: (params: {
    sender: WorkHandoffActor;
    id: string;
    revision: number;
  }) => Promise<WorkHandoffTransition>;
  pauseWorkHandoff: (params: {
    sender: WorkHandoffActor;
    id: string;
    revision: number;
  }) => Promise<WorkHandoffTransition>;
  resumeWorkHandoff: (params: {
    sender: WorkHandoffActor;
    id: string;
    revision: number;
  }) => Promise<WorkHandoffTransition>;
  revisePendingWorkHandoff: (params: {
    sender: WorkHandoffActor;
    id: string;
    revision: number;
    instruction: string;
  }) => Promise<WorkHandoffTransition>;
  reassignPendingWorkHandoff: (params: {
    sender: WorkHandoffActor;
    id: string;
    revision: number;
    currentRecipientUserId: string;
    recipientUserId: string;
    groupId: string;
    workOrderId: string;
  }) => Promise<WorkHandoffTransition>;
  acknowledgeWorkHandoffCancellation: (params: {
    recipient: WorkHandoffActor;
    id: string;
    revision: number;
    claimToken: string;
  }) => Promise<WorkHandoffTransition>;
  escalateWorkHandoffCancellation: (params: {
    sender: WorkHandoffActor;
    id: string;
    revision: number;
  }) => Promise<WorkHandoffTransition>;
  updateWorkHandoff: (params: {
    recipient: WorkHandoffActor;
    id: string;
    revision: number;
    claimToken: string;
    to: 'waiting' | 'completed' | 'failed';
    resultRef?: string;
    waitingReason?: 'data' | 'approval' | 'external_receipt';
    waitingRef?: string;
  }) => Promise<WorkHandoffTransition>;
}

export class WorkHandoffConflictError extends Error {
  constructor() {
    super('Work handoff ID already belongs to different input');
    this.name = 'WorkHandoffConflictError';
  }
}

function requireActor(actor: WorkHandoffActor): void {
  if (
    !/^[a-f\d]{24}$/.test(actor.userId) ||
    !actor.tenantId ||
    actor.tenantId.length > 256 ||
    /\s/.test(actor.tenantId)
  ) {
    throw new Error('INVALID_WORK_HANDOFF_ACTOR');
  }
  const ambient = currentTenantScope();
  if (ambient.kind === 'scoped' && ambient.tenantId !== actor.tenantId) {
    throw new Error('WORK_HANDOFF_TENANT_MISMATCH');
  }
}

function requireInput(input: WorkHandoffInput): void {
  const identifiers = [
    input.id,
    input.senderAgentId,
    input.recipientAgentId,
    input.groupId,
    input.sourceVersion,
  ];
  if (
    !/^[a-f\d]{24}$/.test(input.recipientUserId) ||
    identifiers.some((value) => !value || value.length > 256 || /\s/.test(value)) ||
    !/^[1-9]\d*$/.test(input.groupId) ||
    (!input.taskId && !input.workOrderId) ||
    (input.workOrderId !== undefined && !/^[1-9]\d*$/.test(input.workOrderId)) ||
    (input.taskId !== undefined &&
      (!input.taskId || input.taskId.length > 256 || /\s/.test(input.taskId))) ||
    !input.instruction?.trim() ||
    input.instruction.length > 8000
  ) {
    throw new Error('INVALID_WORK_HANDOFF_INPUT');
  }
}

function toRecord(row: IWorkHandoffDocument): WorkHandoffRecord {
  return {
    id: row.id,
    revision: row.__v,
    senderUserId: row.senderUser.toString(),
    recipientUserId: row.recipientUser.toString(),
    senderAgentId: row.senderAgentId,
    recipientAgentId: row.recipientAgentId,
    groupId: row.groupId,
    ...(row.taskId ? { taskId: row.taskId } : {}),
    ...(row.workOrderId ? { workOrderId: row.workOrderId } : {}),
    sourceVersion: row.sourceVersion,
    instruction: row.instruction,
    status: row.status,
    ...(row.resultRef ? { resultRef: row.resultRef } : {}),
    ...(row.waitingReason ? { waitingReason: row.waitingReason } : {}),
    ...(row.waitingRef ? { waitingRef: row.waitingRef } : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toAdministrativeSummary(row: IWorkHandoffDocument): WorkHandoffAdministrativeSummary {
  return {
    id: row.id,
    revision: row.__v,
    senderUserId: row.senderUser.toString(),
    recipientUserId: row.recipientUser.toString(),
    groupId: row.groupId,
    ...(row.workOrderId ? { workOrderId: row.workOrderId } : {}),
    status: row.status,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function sameInput(
  record: WorkHandoffRecord,
  sender: WorkHandoffActor,
  input: WorkHandoffInput,
): boolean {
  return (
    record.senderUserId === sender.userId &&
    record.recipientUserId === input.recipientUserId &&
    record.senderAgentId === input.senderAgentId &&
    record.recipientAgentId === input.recipientAgentId &&
    record.groupId === input.groupId &&
    record.taskId === input.taskId &&
    record.workOrderId === input.workOrderId &&
    record.sourceVersion === input.sourceVersion &&
    record.instruction === input.instruction
  );
}

/** Storage scope is not work authorization; callers must verify both users against the live Group. */
export function createWorkHandoffMethods(mongoose: typeof import('mongoose')): WorkHandoffMethods {
  const model = (): Model<IWorkHandoffDocument> => createWorkHandoffModel(mongoose);

  async function createWorkHandoff(params: {
    sender: WorkHandoffActor;
    input: WorkHandoffInput;
  }): Promise<WorkHandoffRecord> {
    requireActor(params.sender);
    requireInput(params.input);
    if (params.sender.userId === params.input.recipientUserId) {
      throw new Error('WORK_HANDOFF_SAME_USER');
    }
    const { sender, input } = params;
    const filter = { tenantId: sender.tenantId, id: input.id };
    const existing = await model().findOne(filter).exec();
    if (existing) {
      const record = toRecord(existing);
      if (!sameInput(record, sender, input)) throw new WorkHandoffConflictError();
      return record;
    }
    try {
      const created = await model().create({
        ...filter,
        senderUser: sender.userId,
        recipientUser: input.recipientUserId,
        senderAgentId: input.senderAgentId,
        recipientAgentId: input.recipientAgentId,
        groupId: input.groupId,
        ...(input.taskId ? { taskId: input.taskId } : {}),
        ...(input.workOrderId ? { workOrderId: input.workOrderId } : {}),
        sourceVersion: input.sourceVersion,
        instruction: input.instruction,
        status: 'pending',
      });
      return toRecord(created);
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
      const concurrent = await model().findOne(filter).exec();
      if (!concurrent) throw error;
      const record = toRecord(concurrent);
      if (!sameInput(record, sender, input)) throw new WorkHandoffConflictError();
      return record;
    }
  }

  async function listReceivedWorkHandoffs(params: {
    recipient: WorkHandoffActor;
    cursor?: string;
    groupId?: string;
    workOrderOnly?: boolean;
  }): Promise<{ records: WorkHandoffRecord[]; nextCursor?: string }> {
    requireActor(params.recipient);
    if (params.groupId !== undefined && !/^[1-9]\d*$/.test(params.groupId)) {
      throw new Error('INVALID_WORK_HANDOFF_GROUP');
    }
    if (params.cursor !== undefined && !/^[a-f\d]{24}$/.test(params.cursor)) {
      throw new Error('INVALID_WORK_HANDOFF_CURSOR');
    }
    const rows = await model()
      .find({
        tenantId: params.recipient.tenantId,
        recipientUser: params.recipient.userId,
        ...(params.groupId ? { groupId: params.groupId } : {}),
        ...(params.workOrderOnly ? { workOrderId: { $type: 'string' } } : {}),
        ...(params.cursor ? { _id: { $lt: params.cursor } } : {}),
      })
      .sort({ _id: -1 })
      .limit(51)
      .exec();
    const page = rows.slice(0, 50);
    return {
      records: page.map(toRecord),
      ...(rows.length > 50 ? { nextCursor: page[49]._id.toString() } : {}),
    };
  }

  async function listSentWorkHandoffs(params: {
    sender: WorkHandoffActor;
    cursor?: string;
    groupId: string;
    workOrderOnly: true;
  }): Promise<{ records: WorkHandoffRecord[]; nextCursor?: string }> {
    requireActor(params.sender);
    if (!/^[1-9]\d*$/.test(params.groupId)) throw new Error('INVALID_WORK_HANDOFF_GROUP');
    if (params.cursor !== undefined && !/^[a-f\d]{24}$/.test(params.cursor)) {
      throw new Error('INVALID_WORK_HANDOFF_CURSOR');
    }
    const rows = await model()
      .find({
        tenantId: params.sender.tenantId,
        senderUser: params.sender.userId,
        groupId: params.groupId,
        workOrderId: { $type: 'string' },
        ...(params.cursor ? { _id: { $lt: params.cursor } } : {}),
      })
      .sort({ _id: -1 })
      .limit(51)
      .exec();
    const page = rows.slice(0, 50);
    return {
      records: page.map(toRecord),
      ...(rows.length > 50 ? { nextCursor: page[49]._id.toString() } : {}),
    };
  }

  async function listAdministrativeWorkHandoffs(params: {
    actor: WorkHandoffActor;
    cursor?: string;
    groupId?: string;
  }): Promise<{ records: WorkHandoffAdministrativeSummary[]; nextCursor?: string }> {
    requireActor(params.actor);
    if (params.groupId !== undefined && !/^[1-9]\d*$/.test(params.groupId)) {
      throw new Error('INVALID_WORK_HANDOFF_GROUP');
    }
    if (params.cursor !== undefined && !/^[a-f\d]{24}$/.test(params.cursor)) {
      throw new Error('INVALID_WORK_HANDOFF_CURSOR');
    }
    const rows = await model()
      .find({
        tenantId: params.actor.tenantId,
        workOrderId: { $type: 'string' },
        ...(params.groupId ? { groupId: params.groupId } : {}),
        ...(params.cursor ? { _id: { $lt: params.cursor } } : {}),
      })
      .select('id __v senderUser recipientUser groupId workOrderId status createdAt updatedAt')
      .sort({ _id: -1 })
      .limit(51)
      .exec();
    const page = rows.slice(0, 50);
    return {
      records: page.map(toAdministrativeSummary),
      ...(rows.length > 50 ? { nextCursor: page[49]._id.toString() } : {}),
    };
  }

  async function claimWorkHandoff(params: {
    recipient: WorkHandoffActor;
    id: string;
    revision: number;
    leaseMs: number;
  }): Promise<WorkHandoffClaim> {
    requireActor(params.recipient);
    if (
      !params.id?.trim() ||
      !Number.isSafeInteger(params.revision) ||
      params.revision < 0 ||
      !Number.isSafeInteger(params.leaseMs) ||
      params.leaseMs <= 0
    ) {
      throw new Error('INVALID_WORK_HANDOFF_CLAIM');
    }
    const now = new Date();
    const claimExpiresAt = new Date(now.getTime() + params.leaseMs);
    if (!Number.isFinite(claimExpiresAt.getTime())) throw new Error('INVALID_WORK_HANDOFF_CLAIM');
    const claimToken = randomUUID();
    const scope = {
      tenantId: params.recipient.tenantId,
      recipientUser: params.recipient.userId,
      id: params.id,
    };
    const row = await model()
      .findOneAndUpdate(
        {
          ...scope,
          __v: params.revision,
          $or: [{ status: 'pending' }, { status: 'running', claimExpiresAt: { $lte: now } }],
        },
        {
          $set: { status: 'running', claimToken, claimExpiresAt },
          $unset: { waitingReason: '', waitingRef: '' },
          $inc: { __v: 1 },
        },
        { new: true, runValidators: true },
      )
      .exec();
    if (row) return { status: 'updated', record: toRecord(row), claimToken };
    const current = await model().findOne(scope).select('id').exec();
    return { status: current ? 'conflict' : 'not_found' };
  }

  async function transition(params: {
    actor: WorkHandoffActor;
    role: 'senderUser' | 'recipientUser';
    id: string;
    revision: number;
    from: WorkHandoffStatus;
    to: WorkHandoffStatus;
  }): Promise<WorkHandoffTransition> {
    requireActor(params.actor);
    if (!params.id?.trim() || !Number.isSafeInteger(params.revision) || params.revision < 0) {
      throw new Error('INVALID_WORK_HANDOFF_TRANSITION');
    }
    const scope = {
      tenantId: params.actor.tenantId,
      [params.role]: params.actor.userId,
      id: params.id,
    };
    const row = await model()
      .findOneAndUpdate(
        { ...scope, status: params.from, __v: params.revision },
        {
          $set: { status: params.to },
          $inc: { __v: 1 },
        },
        { new: true, runValidators: true },
      )
      .exec();
    if (row) return { status: 'updated', record: toRecord(row) };
    const current = await model().findOne(scope).select('id').exec();
    return { status: current ? 'conflict' : 'not_found' };
  }

  return {
    createWorkHandoff,
    listReceivedWorkHandoffs,
    listSentWorkHandoffs,
    listAdministrativeWorkHandoffs,
    getReceivedWorkHandoff: async ({ recipient, id }) => {
      requireActor(recipient);
      if (!/^\S{1,256}$/.test(id)) throw new Error('INVALID_WORK_HANDOFF_ID');
      const row = await model()
        .findOne({ tenantId: recipient.tenantId, recipientUser: recipient.userId, id })
        .exec();
      return row ? toRecord(row) : null;
    },
    getSentWorkHandoff: async ({ sender, id }) => {
      requireActor(sender);
      if (!/^\S{1,256}$/.test(id)) throw new Error('INVALID_WORK_HANDOFF_ID');
      const row = await model()
        .findOne({ tenantId: sender.tenantId, senderUser: sender.userId, id })
        .exec();
      return row ? toRecord(row) : null;
    },
    getScopedWorkHandoff: async ({ actor, id, groupId, workOrderId }) => {
      requireActor(actor);
      if (
        !/^\S{1,256}$/.test(id) ||
        !/^[1-9]\d*$/.test(groupId) ||
        !/^[1-9]\d*$/.test(workOrderId)
      ) {
        throw new Error('INVALID_WORK_HANDOFF_SCOPE');
      }
      const row = await model()
        .findOne({ tenantId: actor.tenantId, groupId, workOrderId, id })
        .exec();
      return row ? toRecord(row) : null;
    },
    claimWorkHandoff,
    renewWorkHandoffClaim: async ({ recipient, id, revision, claimToken, leaseMs }) => {
      requireActor(recipient);
      if (
        !/^\S{1,256}$/.test(id) ||
        !Number.isSafeInteger(revision) ||
        revision < 0 ||
        !/^[a-f\d-]{36}$/.test(claimToken) ||
        !Number.isSafeInteger(leaseMs) ||
        leaseMs <= 0
      ) {
        throw new Error('INVALID_WORK_HANDOFF_RENEWAL');
      }
      const now = new Date();
      const claimExpiresAt = new Date(now.getTime() + leaseMs);
      if (!Number.isFinite(claimExpiresAt.getTime()))
        throw new Error('INVALID_WORK_HANDOFF_RENEWAL');
      const scope = { tenantId: recipient.tenantId, recipientUser: recipient.userId, id };
      const row = await model()
        .findOneAndUpdate(
          { ...scope, __v: revision, status: 'running', claimToken, claimExpiresAt: { $gt: now } },
          { $set: { claimExpiresAt }, $inc: { __v: 1 } },
          { new: true, runValidators: true },
        )
        .exec();
      if (row) return { status: 'updated', record: toRecord(row) };
      const current = await model().findOne(scope).select('id').exec();
      return { status: current ? 'conflict' : 'not_found' };
    },
    cancelWorkHandoff: async ({ sender, id, revision }) => {
      requireActor(sender);
      const current = await model()
        .findOne({ tenantId: sender.tenantId, senderUser: sender.userId, id })
        .exec();
      if (!current) return { status: 'not_found' };
      if (current.__v !== revision) return { status: 'conflict' };
      if (
        current.status !== 'pending' &&
        current.status !== 'running' &&
        current.status !== 'waiting' &&
        current.status !== 'paused'
      ) {
        return { status: 'conflict' };
      }
      return await transition({
        actor: sender,
        role: 'senderUser',
        id,
        revision,
        from: current.status,
        to: current.status === 'running' ? 'cancel_requested' : 'cancelled',
      });
    },
    pauseWorkHandoff: async ({ sender, id, revision }) => {
      requireActor(sender);
      if (!/^\S{1,256}$/.test(id) || !Number.isSafeInteger(revision) || revision < 0) {
        throw new Error('INVALID_WORK_HANDOFF_TRANSITION');
      }
      const scope = { tenantId: sender.tenantId, senderUser: sender.userId, id };
      const row = await model()
        .findOneAndUpdate(
          { ...scope, __v: revision, status: 'pending' },
          { $set: { status: 'paused' }, $inc: { __v: 1 } },
          { new: true, runValidators: true },
        )
        .exec();
      if (row) return { status: 'updated', record: toRecord(row) };
      const current = await model().findOne(scope).select('id').exec();
      return { status: current ? 'conflict' : 'not_found' };
    },
    resumeWorkHandoff: async ({ sender, id, revision }) => {
      requireActor(sender);
      if (!/^\S{1,256}$/.test(id) || !Number.isSafeInteger(revision) || revision < 0) {
        throw new Error('INVALID_WORK_HANDOFF_TRANSITION');
      }
      const scope = { tenantId: sender.tenantId, senderUser: sender.userId, id };
      const row = await model()
        .findOneAndUpdate(
          { ...scope, __v: revision, status: 'paused' },
          {
            $set: { status: 'pending' },
            $inc: { __v: 1 },
          },
          { new: true, runValidators: true },
        )
        .exec();
      if (row) return { status: 'updated', record: toRecord(row) };
      const current = await model().findOne(scope).select('id').exec();
      return { status: current ? 'conflict' : 'not_found' };
    },
    revisePendingWorkHandoff: async ({ sender, id, revision, instruction }) => {
      requireActor(sender);
      if (
        !/^\S{1,256}$/.test(id) ||
        !Number.isSafeInteger(revision) ||
        revision < 0 ||
        !instruction.trim() ||
        instruction.length > 8000
      ) {
        throw new Error('INVALID_WORK_HANDOFF_REVISION');
      }
      const scope = { tenantId: sender.tenantId, senderUser: sender.userId, id };
      const row = await model()
        .findOneAndUpdate(
          { ...scope, __v: revision, status: 'pending' },
          { $set: { instruction }, $inc: { __v: 1 } },
          { new: true, runValidators: true },
        )
        .exec();
      if (row) return { status: 'updated', record: toRecord(row) };
      const current = await model().findOne(scope).select('id').exec();
      return { status: current ? 'conflict' : 'not_found' };
    },
    reassignPendingWorkHandoff: async ({
      sender,
      id,
      revision,
      currentRecipientUserId,
      recipientUserId,
      groupId,
      workOrderId,
    }) => {
      requireActor(sender);
      if (
        !/^\S{1,256}$/.test(id) ||
        !Number.isSafeInteger(revision) ||
        revision < 0 ||
        !/^[a-f\d]{24}$/.test(currentRecipientUserId) ||
        !/^[a-f\d]{24}$/.test(recipientUserId) ||
        !/^[1-9]\d*$/.test(groupId) ||
        !/^[1-9]\d*$/.test(workOrderId) ||
        recipientUserId === currentRecipientUserId ||
        recipientUserId === sender.userId
      ) {
        throw new Error('INVALID_WORK_HANDOFF_REASSIGNMENT');
      }
      const scope = { tenantId: sender.tenantId, senderUser: sender.userId, id };
      // Draft creation requires a running claim; this also rejects anomalous old drafts.
      if (
        await createWorkHandoffDraftModel(mongoose).exists({
          tenantId: sender.tenantId,
          handoffId: id,
        })
      ) {
        return { status: 'conflict' };
      }
      const row = await model()
        .findOneAndUpdate(
          {
            ...scope,
            __v: revision,
            status: 'pending',
            recipientUser: currentRecipientUserId,
            groupId,
            workOrderId,
            claimToken: { $exists: false },
            claimExpiresAt: { $exists: false },
            lastDraftId: { $exists: false },
            resultRef: { $exists: false },
            waitingReason: { $exists: false },
            waitingRef: { $exists: false },
          },
          { $set: { recipientUser: recipientUserId }, $inc: { __v: 1 } },
          { new: true, runValidators: true },
        )
        .exec();
      if (row) return { status: 'updated', record: toRecord(row) };
      const current = await model().findOne(scope).select('id').exec();
      return { status: current ? 'conflict' : 'not_found' };
    },
    acknowledgeWorkHandoffCancellation: async ({ recipient, id, revision, claimToken }) => {
      requireActor(recipient);
      if (
        !/^\S{1,256}$/.test(id) ||
        !Number.isSafeInteger(revision) ||
        revision < 0 ||
        !/^[a-f\d-]{36}$/.test(claimToken)
      ) {
        throw new Error('INVALID_WORK_HANDOFF_CANCELLATION');
      }
      const scope = { tenantId: recipient.tenantId, recipientUser: recipient.userId, id };
      const row = await model()
        .findOneAndUpdate(
          { ...scope, __v: revision, status: 'cancel_requested', claimToken },
          {
            $set: { status: 'cancelled' },
            $unset: { claimToken: '', claimExpiresAt: '' },
            $inc: { __v: 1 },
          },
          { new: true, runValidators: true },
        )
        .exec();
      if (row) return { status: 'updated', record: toRecord(row) };
      const current = await model().findOne(scope).select('id').exec();
      return { status: current ? 'conflict' : 'not_found' };
    },
    escalateWorkHandoffCancellation: async ({ sender, id, revision }) => {
      requireActor(sender);
      if (!/^\S{1,256}$/.test(id) || !Number.isSafeInteger(revision) || revision < 0) {
        throw new Error('INVALID_WORK_HANDOFF_CANCELLATION');
      }
      const scope = { tenantId: sender.tenantId, senderUser: sender.userId, id };
      const row = await model()
        .findOneAndUpdate(
          {
            ...scope,
            __v: revision,
            status: 'cancel_requested',
            claimExpiresAt: { $lte: new Date() },
          },
          { $set: { status: 'needs_attention' }, $inc: { __v: 1 } },
          { new: true, runValidators: true },
        )
        .exec();
      if (row) return { status: 'updated', record: toRecord(row) };
      const current = await model().findOne(scope).select('id').exec();
      return { status: current ? 'conflict' : 'not_found' };
    },
    updateWorkHandoff: async ({
      recipient,
      id,
      revision,
      claimToken,
      to,
      resultRef,
      waitingReason,
      waitingRef,
    }) => {
      requireActor(recipient);
      if (
        !/^\S{1,256}$/.test(id) ||
        !Number.isSafeInteger(revision) ||
        revision < 0 ||
        !/^[a-f\d-]{36}$/.test(claimToken)
      ) {
        throw new Error('INVALID_WORK_HANDOFF_TRANSITION');
      }
      if (to === 'completed' && (!resultRef || !/^\S{1,256}$/.test(resultRef))) {
        throw new Error('WORK_HANDOFF_RESULT_REQUIRED');
      }
      const draftId =
        to === 'completed' && resultRef?.startsWith('draft:') ? resultRef.slice(6) : null;
      if (draftId !== null && !/^[a-f\d-]{36}$/.test(draftId)) {
        throw new Error('INVALID_WORK_HANDOFF_DRAFT_REFERENCE');
      }
      if (to === 'waiting' && (!waitingReason || !waitingRef || !/^\S{1,256}$/.test(waitingRef))) {
        throw new Error('WORK_HANDOFF_WAITING_REASON_REQUIRED');
      }
      const scope = { tenantId: recipient.tenantId, recipientUser: recipient.userId, id };
      const row = await model()
        .findOneAndUpdate(
          {
            ...scope,
            __v: revision,
            status: 'running',
            claimToken,
            claimExpiresAt: { $gt: new Date() },
            ...(draftId !== null ? { lastDraftId: draftId } : {}),
          },
          {
            $set: {
              status: to,
              ...(resultRef ? { resultRef } : {}),
              ...(to === 'waiting' ? { waitingReason, waitingRef } : {}),
            },
            $unset: { claimToken: '', claimExpiresAt: '' },
            $inc: { __v: 1 },
          },
          { new: true, runValidators: true },
        )
        .exec();
      if (row) return { status: 'updated', record: toRecord(row) };
      const current = await model().findOne(scope).select('id').exec();
      return { status: current ? 'conflict' : 'not_found' };
    },
  };
}

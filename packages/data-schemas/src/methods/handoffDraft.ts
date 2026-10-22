import { z } from 'zod';
import type { Model } from 'mongoose';
import type { IWorkHandoffDraftDocument, WorkHandoffDraftRecord } from '~/types/handoffDraft';
import type { WorkHandoffRecord } from '~/types/handoff';
import type { WorkHandoffActor } from './handoff';
import { createWorkHandoffDraftModel } from '~/models/handoffDraft';
import { createWorkHandoffModel } from '~/models/handoff';
import { currentTenantScope } from '~/tenant/policy';

const uuid = z.string().uuid();
const actorSchema = z.object({
  tenantId: z.string().min(1).max(256).regex(/^\S+$/),
  userId: z.string().regex(/^[a-f\d]{24}$/),
});
const saveInput = z.object({
  id: uuid,
  handoffId: uuid,
  revision: z.number().int().nonnegative().safe(),
  claimToken: uuid,
  content: z
    .string()
    .max(16000)
    .refine((value) => value.trim().length > 0),
});

export interface WorkHandoffDraftInput {
  id: string;
  handoffId: string;
  revision: number;
  claimToken: string;
  content: string;
}

export interface WorkHandoffDraftMethods {
  saveWorkHandoffDraft: (params: {
    recipient: WorkHandoffActor;
    input: WorkHandoffDraftInput;
  }) => Promise<WorkHandoffDraftRecord>;
  verifyWorkHandoffDraft: (params: {
    recipient: WorkHandoffActor;
    handoff: WorkHandoffRecord;
    resultRef: string;
  }) => Promise<boolean>;
  getSentWorkHandoffResult: (params: {
    sender: WorkHandoffActor;
    handoffId: string;
  }) => Promise<{ id: string; content: string; createdAt: Date } | null>;
}

export class WorkHandoffDraftConflictError extends Error {
  constructor() {
    super('WORK_HANDOFF_DRAFT_ID_CONFLICT');
    this.name = 'WorkHandoffDraftConflictError';
  }
}

export class WorkHandoffClaimNotCurrentError extends Error {
  constructor() {
    super('WORK_HANDOFF_CLAIM_NOT_CURRENT');
    this.name = 'WorkHandoffClaimNotCurrentError';
  }
}

function requireRecipient(recipient: WorkHandoffActor): void {
  if (!actorSchema.safeParse(recipient).success) throw new Error('INVALID_WORK_HANDOFF_ACTOR');
  const ambient = currentTenantScope();
  if (ambient.kind === 'scoped' && ambient.tenantId !== recipient.tenantId)
    throw new Error('WORK_HANDOFF_TENANT_MISMATCH');
}

function toRecord(row: IWorkHandoffDraftDocument): WorkHandoffDraftRecord {
  return {
    id: row.id,
    handoffId: row.handoffId,
    recipientUserId: row.recipientUser.toString(),
    groupId: row.groupId,
    workOrderId: row.workOrderId,
    sourceVersion: row.sourceVersion,
    content: row.content,
    committed: row.committed,
    createdAt: row.createdAt,
  };
}

function matches(
  row: IWorkHandoffDraftDocument,
  recipient: WorkHandoffActor,
  input: WorkHandoffDraftInput,
  handoff: { groupId: string; workOrderId?: string; sourceVersion: string },
): boolean {
  return (
    row.recipientUser.toString() === recipient.userId &&
    row.handoffId === input.handoffId &&
    row.groupId === handoff.groupId &&
    row.workOrderId === handoff.workOrderId &&
    row.sourceVersion === handoff.sourceVersion &&
    row.content === input.content
  );
}

/** Storage only: the caller still has to check live work/agent authority before this write. */
export function createWorkHandoffDraftMethods(
  mongoose: typeof import('mongoose'),
): WorkHandoffDraftMethods {
  const drafts = (): Model<IWorkHandoffDraftDocument> => createWorkHandoffDraftModel(mongoose);
  const handoffs = () => createWorkHandoffModel(mongoose);

  return {
    getSentWorkHandoffResult: async ({ sender, handoffId }) => {
      requireRecipient(sender);
      if (!uuid.safeParse(handoffId).success) throw new Error('INVALID_WORK_HANDOFF_ID');
      const handoff = await handoffs()
        .findOne({ tenantId: sender.tenantId, senderUser: sender.userId, id: handoffId })
        .exec();
      if (
        !handoff ||
        handoff.status !== 'completed' ||
        !handoff.workOrderId ||
        !handoff.lastDraftId ||
        handoff.resultRef !== `draft:${handoff.lastDraftId}`
      )
        return null;
      const draft = await drafts()
        .findOne({
          tenantId: sender.tenantId,
          id: handoff.lastDraftId,
          handoffId,
          recipientUser: handoff.recipientUser,
          groupId: handoff.groupId,
          workOrderId: handoff.workOrderId,
          sourceVersion: handoff.sourceVersion,
          committed: true,
        })
        .exec();
      return draft ? { id: draft.id, content: draft.content, createdAt: draft.createdAt } : null;
    },
    saveWorkHandoffDraft: async ({ recipient, input }) => {
      requireRecipient(recipient);
      const parsed = saveInput.safeParse(input);
      if (!parsed.success) throw new Error('INVALID_WORK_HANDOFF_DRAFT');
      const checked = parsed.data;
      const scope = { tenantId: recipient.tenantId, id: checked.id };
      const handoffScope = {
        tenantId: recipient.tenantId,
        recipientUser: recipient.userId,
        id: checked.handoffId,
      };
      const handoff = await handoffs().findOne(handoffScope).exec();
      if (!handoff || !handoff.workOrderId) throw new WorkHandoffClaimNotCurrentError();
      const confirm = async (): Promise<WorkHandoffDraftRecord> => {
        const confirmed = await drafts()
          .findOneAndUpdate(
            { ...scope, recipientUser: recipient.userId, committed: false },
            { $set: { committed: true } },
            { new: true, runValidators: true },
          )
          .exec();
        if (confirmed) return toRecord(confirmed);
        const current = await drafts().findOne(scope).exec();
        if (current?.committed === true && matches(current, recipient, checked, handoff))
          return toRecord(current);
        throw new Error('WORK_HANDOFF_DRAFT_CONFIRMATION_FAILED');
      };
      const mark = async (): Promise<WorkHandoffDraftRecord> => {
        const marked = await handoffs()
          .findOneAndUpdate(
            {
              ...handoffScope,
              status: 'running',
              __v: checked.revision,
              claimToken: checked.claimToken,
              claimExpiresAt: { $gt: new Date() },
            },
            { $set: { lastDraftId: checked.id } },
            { new: true, runValidators: true },
          )
          .exec();
        if (marked) return confirm();
        const current = await handoffs().findOne(handoffScope).exec();
        if (current?.lastDraftId === checked.id) return confirm();
        await drafts().deleteOne({ ...scope, recipientUser: recipient.userId, committed: false });
        throw new WorkHandoffClaimNotCurrentError();
      };
      const recover = async (
        row: IWorkHandoffDraftDocument,
        source: {
          groupId: string;
          workOrderId?: string;
          sourceVersion: string;
          lastDraftId?: string;
        },
      ): Promise<WorkHandoffDraftRecord> => {
        if (!matches(row, recipient, checked, source)) throw new WorkHandoffDraftConflictError();
        if (row.committed === true) return toRecord(row);
        if (source.lastDraftId === checked.id) return confirm();
        if (
          handoff.status !== 'running' ||
          handoff.__v !== checked.revision ||
          handoff.claimToken !== checked.claimToken ||
          !handoff.claimExpiresAt ||
          handoff.claimExpiresAt <= new Date()
        )
          throw new WorkHandoffClaimNotCurrentError();
        return mark();
      };
      const existing = await drafts().findOne(scope).exec();
      if (existing) return recover(existing, handoff);
      if (
        handoff.status !== 'running' ||
        handoff.__v !== checked.revision ||
        handoff.claimToken !== checked.claimToken ||
        !handoff.claimExpiresAt ||
        handoff.claimExpiresAt <= new Date()
      )
        throw new WorkHandoffClaimNotCurrentError();
      try {
        await drafts().create({
          ...scope,
          handoffId: checked.handoffId,
          recipientUser: recipient.userId,
          groupId: handoff.groupId,
          workOrderId: handoff.workOrderId,
          sourceVersion: handoff.sourceVersion,
          content: checked.content,
          committed: false,
        });
      } catch (error) {
        if ((error as { code?: number }).code !== 11000) throw error;
        const concurrent = await drafts().findOne(scope).exec();
        if (!concurrent) throw error;
        const currentHandoff = await handoffs().findOne(handoffScope).exec();
        if (!currentHandoff) throw new WorkHandoffClaimNotCurrentError();
        if (!matches(concurrent, recipient, checked, currentHandoff))
          throw new WorkHandoffDraftConflictError();
        if (concurrent.committed) return toRecord(concurrent);
        return recover(concurrent, currentHandoff);
      }
      return mark();
    },
    verifyWorkHandoffDraft: async ({ recipient, handoff, resultRef }) => {
      requireRecipient(recipient);
      if (
        handoff.recipientUserId !== recipient.userId ||
        !handoff.workOrderId ||
        !resultRef.startsWith('draft:') ||
        !uuid.safeParse(resultRef.slice(6)).success
      ) {
        return false;
      }
      const row = await drafts()
        .findOne({
          tenantId: recipient.tenantId,
          recipientUser: recipient.userId,
          id: resultRef.slice(6),
          handoffId: handoff.id,
          groupId: handoff.groupId,
          workOrderId: handoff.workOrderId,
          sourceVersion: handoff.sourceVersion,
          committed: true,
        })
        .select('id')
        .exec();
      if (!row) return false;
      const current = await handoffs()
        .findOne({
          tenantId: recipient.tenantId,
          recipientUser: recipient.userId,
          id: handoff.id,
          lastDraftId: resultRef.slice(6),
          status: 'running',
        })
        .select('id')
        .exec();
      return current !== null;
    },
  };
}

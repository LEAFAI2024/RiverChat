import { createHash, createHmac } from 'node:crypto';
import { privateEmailDraftPreviewSchema } from 'librechat-data-provider';
import type { PrivateEmailSendJournal, PrivateEmailSendReservation } from '@librechat/data-schemas';
import type { PrivateEmailSentReference } from 'librechat-data-provider';
import type { PrivateEmailDraftPreview } from 'librechat-data-provider';
import type { ManualDraftScope } from './draftManualSend';
import type { ManualDraftPlan } from './draftManualSend';

export type ManualDraftJournal = Omit<PrivateEmailSendJournal, 'markDispatch'> & {
  markDispatch: (
    reservation: PrivateEmailSendReservation,
    sealedIntent?: string,
    draftKey?: string,
  ) => Promise<void>;
  listDraftSent?: (
    scope: Pick<
      PrivateEmailSendReservation,
      'tenantId' | 'userId' | 'projectId' | 'conversationId' | 'mailboxId' | 'mailboxRevision'
    >,
    draftKey: string,
  ) => Promise<PrivateEmailSentReference[]>;
};
type ManualDraftJournalAdapter = {
  reservation: (plan: Readonly<ManualDraftPlan>, ticket: string) => PrivateEmailSendReservation;
  listReceipts: (
    scope: ManualDraftScope,
    draft: PrivateEmailDraftPreview,
  ) => Promise<PrivateEmailSentReference[]>;
  lookup: (
    plan: Readonly<ManualDraftPlan>,
    ticket: string,
  ) => Promise<'absent' | 'pending' | 'sent' | 'conflict'>;
  reserve: (
    plan: Readonly<ManualDraftPlan>,
    ticket: string,
  ) => Promise<'acquired' | 'accepted' | 'pending' | 'denied'>;
  authorizeAndBegin: (
    plan: Readonly<ManualDraftPlan>,
    ticket: string,
    mime: Buffer,
  ) => Promise<boolean>;
  releaseBeforeDispatch: (plan: Readonly<ManualDraftPlan>, ticket: string) => Promise<void>;
  readAccepted: (
    plan: Readonly<ManualDraftPlan>,
    ticket: string,
  ) => Promise<PrivateEmailSentReference | null>;
  complete: (
    plan: Readonly<ManualDraftPlan>,
    ticket: string,
    sent?: PrivateEmailSentReference,
  ) => Promise<void>;
};

/** Durable deduplication and dispatch authority for a reviewed draft. */
export function createManualDraftJournal(deps: {
  key: Buffer;
  journal: ManualDraftJournal;
  runAsOwner: <T>(
    owner: { tenantId: string; userId: string },
    work: () => Promise<T>,
  ) => Promise<T>;
  authorizeBeforeDispatch: (plan: Readonly<ManualDraftPlan>, mime: Buffer) => Promise<boolean>;
}): ManualDraftJournalAdapter {
  if (!Buffer.isBuffer(deps.key) || deps.key.length !== 32)
    throw new Error('EMAIL_DRAFT_JOURNAL_KEY_INVALID');
  const id = (domain: string, value: unknown) => {
    const bytes = createHmac('sha256', deps.key)
      .update(domain)
      .update(JSON.stringify(value))
      .digest()
      .subarray(0, 16);
    bytes[6] = (bytes[6] & 0x0f) | 0x80;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = bytes.toString('hex');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  };
  const draftKey = (scope: ManualDraftScope, draft: PrivateEmailDraftPreview) =>
    createHmac('sha256', deps.key)
      .update('manual-draft-receipt-v1')
      .update(
        JSON.stringify([scope.tenantId, scope.userId, privateEmailDraftPreviewSchema.parse(draft)]),
      )
      .digest('hex');
  const reservation = (
    plan: Readonly<ManualDraftPlan>,
    ticket: string,
  ): PrivateEmailSendReservation => ({
    ...plan.scope,
    projectId: plan.draft.projectId,
    conversationId: plan.draft.conversationId,
    mailboxId: plan.draft.mailboxId,
    mailboxRevision: plan.draft.mailboxRevision,
    operationId: id('manual-draft-operation-v1', [
      plan.scope.tenantId,
      plan.scope.userId,
      plan.draft,
      plan.sourceRevision,
      plan.mimeHash,
    ]),
    attemptId: id('manual-draft-attempt-v1', ticket),
    digest: plan.mimeHash,
  });
  return {
    reservation,
    async listReceipts(scope: ManualDraftScope, draft: PrivateEmailDraftPreview) {
      if (!deps.journal.listDraftSent) throw new Error('EMAIL_RECEIPTS_UNAVAILABLE');
      return deps.runAsOwner(scope, () =>
        deps.journal.listDraftSent!(
          {
            tenantId: scope.tenantId,
            userId: scope.userId,
            projectId: draft.projectId,
            conversationId: draft.conversationId,
            mailboxId: draft.mailboxId,
            mailboxRevision: draft.mailboxRevision,
          },
          draftKey(scope, draft),
        ),
      );
    },
    async lookup(plan: Readonly<ManualDraftPlan>, ticket: string) {
      const entry = reservation(plan, ticket);
      return deps.runAsOwner(entry, () => deps.journal.lookup(entry));
    },
    async reserve(plan: Readonly<ManualDraftPlan>, ticket: string) {
      const entry = reservation(plan, ticket);
      const result = await deps.runAsOwner(entry, () => deps.journal.reserve(entry));
      if (result === 'sent') return 'accepted' as const;
      if (result === 'conflict') return 'denied' as const;
      return result;
    },
    async authorizeAndBegin(plan: Readonly<ManualDraftPlan>, ticket: string, mime: Buffer) {
      if (
        !Buffer.isBuffer(mime) ||
        createHash('sha256').update(mime).digest('hex') !== plan.mimeHash
      )
        return false;
      if (!(await deps.authorizeBeforeDispatch(plan, mime))) return false;
      const entry = reservation(plan, ticket);
      await deps.runAsOwner(entry, () =>
        deps.journal.markDispatch(
          entry,
          `manual-draft-v1:${ticket}`,
          draftKey(plan.scope, plan.draft),
        ),
      );
      return true;
    },
    async releaseBeforeDispatch(plan: Readonly<ManualDraftPlan>, ticket: string) {
      const entry = reservation(plan, ticket);
      await deps.runAsOwner(entry, () => deps.journal.releaseBeforeDispatch(entry));
    },
    async readAccepted(plan: Readonly<ManualDraftPlan>, ticket: string) {
      const entry = reservation(plan, ticket);
      const evidence = await deps.runAsOwner(entry, () => deps.journal.readSentEvidence(entry));
      return evidence?.sentCopy ?? null;
    },
    async complete(
      plan: Readonly<ManualDraftPlan>,
      ticket: string,
      sent?: PrivateEmailSentReference,
    ) {
      const entry = reservation(plan, ticket);
      await deps.runAsOwner(entry, () => deps.journal.complete(entry, sent));
    },
  };
}

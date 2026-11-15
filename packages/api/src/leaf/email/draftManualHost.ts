import { createHash } from 'node:crypto';
import type { ActionPolicy, PrivateEmailDraftPreview } from 'librechat-data-provider';
import type { PrivateEmailSendReservation } from '@librechat/data-schemas';
import type { PrivateEmailSentPreview } from 'librechat-data-provider';
import type { Request } from 'express';
import type { ManualDraftPlan, ManualDraftScope } from './draftManualSend';
import type { createPrivateEmailDraftSource } from './draftSource';
import type { createPrivateEmailSendProvider } from './sendHost';
import type { ManualDraftJournal } from './draftManualJournal';
import type { PrivateEmailCrsAssessment } from './sendCrs';
import type { PrivateDraftContents } from './draftParse';
import { createManualDraftSendService, parseManualDraftPlan } from './draftManualSend';
import { createManualDraftReviewVault } from './draftManualVault';
import { createManualDraftJournal } from './draftManualJournal';
import { matchesPrivateEmailCrsPolicy } from './sendCrs';
import { parsePrivateDraftMime } from './draftParse';
import { editPrivateDraftMime } from './draftEdit';

/** Connects the manual draft service to the host's real authorization, journal and mail transport. */
type ManualDraftHost = {
  service: ReturnType<typeof createManualDraftSendService>;
  listReceipts?: (
    scope: ManualDraftScope,
    draft: PrivateEmailDraftPreview,
  ) => Promise<PrivateEmailSentPreview[]>;
  authorizeGrant: (
    reservation: PrivateEmailSendReservation,
    sealedIntent: string,
  ) => Promise<boolean>;
};

export function createManualDraftHost(deps: {
  key: Buffer;
  reviewLifetimeMs: number;
  now: () => number;
  source: ReturnType<typeof createPrivateEmailDraftSource>;
  journal: ManualDraftJournal;
  runAsOwner: <T>(
    owner: { tenantId: string; userId: string },
    work: () => Promise<T>,
  ) => Promise<T>;
  authorize: (scope: ManualDraftScope, draft: PrivateEmailDraftPreview) => Promise<boolean>;
  resolveGroup: (
    scope: ManualDraftScope,
    draft: PrivateEmailDraftPreview,
  ) => Promise<string | null>;
  readPolicies: (scope: ManualDraftScope, groupId: string) => Promise<ActionPolicy[]>;
  assess: (
    scope: ManualDraftScope,
    draft: PrivateEmailDraftPreview,
    contents: PrivateDraftContents,
    request?: Request,
  ) => Promise<PrivateEmailCrsAssessment>;
  connectionFor: (
    scope: ManualDraftScope,
    draft: PrivateEmailDraftPreview,
    from: string,
  ) => Promise<Parameters<ReturnType<typeof createPrivateEmailSendProvider>>[0]>;
  provider: ReturnType<typeof createPrivateEmailSendProvider>;
}): ManualDraftHost {
  const vault = createManualDraftReviewVault({
    key: deps.key,
    lifetimeMs: deps.reviewLifetimeMs,
    now: deps.now,
  });
  const revalidate = async (
    scope: ManualDraftScope,
    draft: PrivateEmailDraftPreview,
    revision: string,
  ) => {
    const { projectId, conversationId, ...identity } = draft;
    const result = await deps.source.revalidate(
      { ...scope, surface: 'ai', projectId, conversationId },
      identity,
      revision,
    );
    return result.ok ? { ok: true as const, mime: result.mime } : result;
  };
  const validatePlan = async (plan: Readonly<ManualDraftPlan>, mime: Buffer) => {
    if (!(await deps.authorize(plan.scope, plan.draft))) return false;
    const current = await revalidate(plan.scope, plan.draft, plan.sourceRevision);
    if (!current.ok) return false;
    const edited = editPrivateDraftMime(current.mime, plan.sourceRevision, plan.edit);
    if (!edited.ok || edited.revision !== plan.mimeHash || !edited.mime.equals(mime)) return false;
    const group = await deps.resolveGroup(plan.scope, plan.draft);
    if (!group || group !== plan.assessment.policyGroupId) return false;
    const policies = await deps.readPolicies(plan.scope, group);
    return (
      matchesPrivateEmailCrsPolicy(plan.assessment, group, policies) &&
      (await deps.authorize(plan.scope, plan.draft))
    );
  };
  const journal = createManualDraftJournal({
    key: deps.key,
    journal: deps.journal,
    runAsOwner: deps.runAsOwner,
    authorizeBeforeDispatch: validatePlan,
  });
  const service = createManualDraftSendService({
    authorize: deps.authorize,
    revalidate,
    assess: deps.assess,
    issueReview: async (plan) => {
      const current = await revalidate(plan.scope, plan.draft, plan.sourceRevision);
      if (!current.ok) throw new Error('EMAIL_DRAFT_REVIEW_UNAVAILABLE');
      const edited = editPrivateDraftMime(current.mime, plan.sourceRevision, plan.edit);
      if (!edited.ok || !(await validatePlan(plan, edited.mime))) {
        throw new Error('EMAIL_DRAFT_REVIEW_UNAVAILABLE');
      }
      return vault.issue(plan);
    },
    readReview: async (scope, ticket) => vault.read(scope, ticket),
    ...journal,
    send: async (plan, ticket, mime, beforeDispatch) => {
      const contents = parsePrivateDraftMime(mime);
      if (!contents) throw new Error('EMAIL_DRAFT_INVALID');
      const recipients = [...contents.to, ...contents.cc];
      const connection = await deps.connectionFor(plan.scope, plan.draft, contents.from);
      return deps.provider(connection, { from: contents.from, recipients }, mime, {
        reservation: journal.reservation(plan, ticket),
        content: {
          from: contents.from,
          envelopeFrom: contents.from,
          envelopeRecipients: recipients,
        },
        beforeDispatch,
      });
    },
  });
  return {
    service,
    listReceipts: async (scope: ManualDraftScope, draft: PrivateEmailDraftPreview) => {
      if (!(await deps.authorize(scope, draft))) throw new Error('EMAIL_DRAFT_DENIED');
      const sent = await journal.listReceipts(scope, draft);
      if (!(await deps.authorize(scope, draft))) throw new Error('EMAIL_DRAFT_DENIED');
      return sent.map((item) => ({
        ...item,
        mailboxId: draft.mailboxId,
        mailboxRevision: draft.mailboxRevision,
      }));
    },
    /** Invoked by the existing one-use Roundcube grant consumer at redemption. */
    async authorizeGrant(
      reservation: PrivateEmailSendReservation,
      sealedIntent: string,
    ): Promise<boolean> {
      const prefix = 'manual-draft-v1:';
      if (!sealedIntent.startsWith(prefix)) return false;
      const ticket = sealedIntent.slice(prefix.length);
      const scope = {
        tenantId: reservation.tenantId,
        userId: reservation.userId,
        sessionId: reservation.sessionId,
      };
      const plan = parseManualDraftPlan(vault.read(scope, ticket));
      if (!plan) return false;
      const expected = journal.reservation(plan, ticket);
      if (
        expected.tenantId !== reservation.tenantId ||
        expected.userId !== reservation.userId ||
        expected.sessionId !== reservation.sessionId ||
        expected.projectId !== reservation.projectId ||
        expected.conversationId !== reservation.conversationId ||
        expected.mailboxId !== reservation.mailboxId ||
        expected.mailboxRevision !== reservation.mailboxRevision ||
        expected.operationId !== reservation.operationId ||
        expected.attemptId !== reservation.attemptId ||
        expected.digest !== reservation.digest
      )
        return false;
      const current = await revalidate(scope, plan.draft, plan.sourceRevision);
      if (!current.ok) return false;
      const edited = editPrivateDraftMime(current.mime, plan.sourceRevision, plan.edit);
      if (
        !edited.ok ||
        createHash('sha256').update(edited.mime).digest('hex') !== reservation.digest
      )
        return false;
      return validatePlan(plan, edited.mime);
    },
  };
}

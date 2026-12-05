import { createHash, randomUUID } from 'node:crypto';
import { privateEmailSentReferenceSchema } from 'librechat-data-provider';
import type { PrivateEmailSentReference } from 'librechat-data-provider';
import type { Connection } from 'mongoose';
import { SYSTEM_TENANT_ID, tenantStorage } from '~/config/tenantContext';

export type PrivateEmailSendReservation = {
  tenantId: string;
  userId: string;
  sessionId: string;
  projectId: string | null;
  conversationId: string;
  mailboxId: string;
  mailboxRevision: number;
  operationId: string;
  attemptId: string;
  digest: string;
  /** Hub IDs are a source-side cross-reference; the Email HMAC operation key remains native dedupe. */
  workSessionBinding?: {
    operationId: string;
    attemptId: string;
    toolCallId: string;
    workScope?: { workId: string; argumentsDigest: string };
  };
};

type Record = Omit<PrivateEmailSendReservation, 'sessionId' | 'workSessionBinding'> & {
  _id: string;
  sessionHash: string;
  state: 'reserved' | 'dispatching' | 'sent' | 'released';
  attemptHistory?: Array<{ attemptId: string; state: 'released' }>;
  grant?: PrivateEmailSendGrant;
  grantConsumed?: boolean;
  sealedIntent?: string;
  sentCopy?: PrivateEmailSentReference;
  workSessionRawCompletion?: {
    outcomeEvidenceRef: string;
    workId: string;
    argumentsDigest: string;
    rawEvidenceRef: string;
  };
  draftKey?: string;
  workSessionBindings?: Array<{
    operationId: string;
    attemptId: string;
    toolCallId: string;
    nativeAttemptId: string;
    workScope?: { workId: string; argumentsDigest: string };
    evidenceRef: string;
  }>;
};

const MAX_RELEASED_EMAIL_SEND_ATTEMPTS = 256;

export type PrivateEmailDraftReceiptScope = Pick<
  PrivateEmailSendReservation,
  'tenantId' | 'userId' | 'projectId' | 'conversationId' | 'mailboxId' | 'mailboxRevision'
>;

export type PrivateEmailSendGrant = {
  ticketHash: string;
  mimeHash: string;
  sessionHash: string;
  envelopeHash: string;
  expiresAt: Date;
};

export type PrivateEmailSendWorkSessionEvidenceScope = Pick<
  PrivateEmailSendReservation,
  | 'tenantId'
  | 'userId'
  | 'sessionId'
  | 'projectId'
  | 'conversationId'
  | 'mailboxId'
  | 'mailboxRevision'
> & {
  operationId: string;
  attemptId: string;
  toolCallId: string;
  nativeAttemptId: string;
  evidenceRef: string;
  workScope?: { workId: string; argumentsDigest: string };
};

export type PrivateEmailSendWorkSessionLookupScope = Pick<
  PrivateEmailSendWorkSessionEvidenceScope,
  | 'tenantId'
  | 'userId'
  | 'sessionId'
  | 'projectId'
  | 'conversationId'
  | 'mailboxId'
  | 'mailboxRevision'
  | 'operationId'
  | 'attemptId'
  | 'toolCallId'
>;

export type PrivateEmailSendWorkSessionEvidence = {
  operationId: string;
  attemptId: string;
  toolCallId: string;
  nativeOperationId: string;
  nativeAttemptId: string;
  state: Record['state'] | 'released';
};

type SendRawCompletionScope = PrivateEmailSendWorkSessionEvidenceScope & {
  workId: string;
  argumentsDigest: string;
};

export type PrivateEmailSendJournal = {
  armGrant: (
    reservation: PrivateEmailSendReservation,
    grant: PrivateEmailSendGrant,
  ) => Promise<void>;
  consumeGrant: (
    reservation: PrivateEmailSendReservation,
    grant: PrivateEmailSendGrant,
  ) => Promise<boolean>;
  lookup: (
    reservation: PrivateEmailSendReservation,
  ) => Promise<'absent' | 'pending' | 'sent' | 'conflict'>;
  reserve: (
    reservation: PrivateEmailSendReservation,
  ) => Promise<'acquired' | 'pending' | 'sent' | 'conflict'>;
  markDispatch: (
    reservation: PrivateEmailSendReservation,
    sealedIntent?: string,
    draftKey?: string,
  ) => Promise<void>;
  listDraftSent?: (
    scope: PrivateEmailDraftReceiptScope,
    draftKey: string,
  ) => Promise<PrivateEmailSentReference[]>;
  /** Null means no intent was persisted; storage failures propagate. */
  readIntent: (reservation: PrivateEmailSendReservation) => Promise<string | null>;
  complete: (
    reservation: PrivateEmailSendReservation,
    sentCopy?: PrivateEmailSentReference,
  ) => Promise<void>;
  readSentEvidence: (reservation: PrivateEmailSendReservation) => Promise<{
    attemptId: string;
    sealedIntent?: string;
    sentCopy?: PrivateEmailSentReference;
  } | null>;
  /** Returns only source-owned attempt state; never returns message content or recipients. */
  readAttemptEvidence: (reservation: PrivateEmailSendReservation) => Promise<{
    operationId: string;
    attemptId: string;
    state: Record['state'];
  } | null>;
  /** Persist an immutable Hub-to-Email attempt cross-reference and return its opaque source ref. */
  bindWorkSessionAttempt: (
    reservation: PrivateEmailSendReservation,
    nativeAttemptId: string,
  ) => Promise<string | null>;
  /** Read minimal attempt evidence by the opaque ref under the current tenant/user/session scope. */
  readWorkSessionEvidence: (
    scope: PrivateEmailSendWorkSessionEvidenceScope,
  ) => Promise<PrivateEmailSendWorkSessionEvidence | null>;
  /** Resolve the persisted source attempt for Hub IDs under fresh Email scope. */
  resolveWorkSessionEvidence: (
    scope: PrivateEmailSendWorkSessionLookupScope,
  ) => Promise<(PrivateEmailSendWorkSessionEvidence & { evidenceRef: string }) | null>;
  recordWorkSessionRawCompletion: (scope: SendRawCompletionScope) => Promise<string | null>;
  readWorkSessionRawCompletion: (
    scope: SendRawCompletionScope,
    rawEvidenceRef: string,
  ) => Promise<boolean>;
  releaseBeforeDispatch: (reservation: PrivateEmailSendReservation) => Promise<void>;
  cancelBeforeProviderCall: (reservation: PrivateEmailSendReservation) => Promise<void>;
};

/** Durable deduplication only; callers must separately enforce current authorization and approval. */
export function createPrivateEmailSendJournal(connection: Connection): PrivateEmailSendJournal {
  const writeConcern = { w: 'majority' as const };
  let receiptIndexReady: Promise<string> | undefined;
  let workSessionBindingIndexReady: Promise<string> | undefined;
  function validateGrant(grant: PrivateEmailSendGrant) {
    if (
      [grant.ticketHash, grant.mimeHash, grant.sessionHash, grant.envelopeHash].some(
        (value) => typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value),
      ) ||
      !(grant.expiresAt instanceof Date) ||
      !Number.isFinite(grant.expiresAt.getTime())
    )
      throw new Error('EMAIL_SEND_GRANT_INVALID');
  }
  function record(reservation: PrivateEmailSendReservation): Record {
    const {
      tenantId,
      userId,
      sessionId,
      projectId,
      conversationId,
      mailboxId,
      mailboxRevision,
      operationId,
      attemptId,
      digest,
    } = reservation;
    const ids = [tenantId, userId, conversationId, mailboxId, operationId, attemptId];
    if (projectId !== null) ids.push(projectId);
    if (
      ids.some(
        (id) =>
          typeof id !== 'string' ||
          !id ||
          id.length > 256 ||
          id.trim() !== id ||
          /\p{Cc}/u.test(id),
      ) ||
      !/^[a-f0-9]{64}$/.test(sessionId) ||
      !/^[a-f0-9]{64}$/.test(digest) ||
      !Number.isSafeInteger(mailboxRevision) ||
      mailboxRevision < 1
    )
      throw new Error('EMAIL_SEND_RESERVATION_INVALID');
    if (reservation.workSessionBinding !== undefined) {
      const binding = reservation.workSessionBinding;
      const bindingIds = [binding?.operationId, binding?.attemptId, binding?.toolCallId];
      if (
        bindingIds.some(
          (id) =>
            typeof id !== 'string' ||
            !id ||
            id.length > 256 ||
            id.trim() !== id ||
            /\p{Cc}/u.test(id),
        )
      )
        throw new Error('EMAIL_SEND_WORK_SESSION_BINDING_INVALID');
    }
    return {
      _id: JSON.stringify([tenantId, mailboxId, operationId]),
      tenantId,
      userId,
      sessionHash: createHash('sha256').update(sessionId).digest('hex'),
      projectId,
      conversationId,
      mailboxId,
      mailboxRevision,
      operationId,
      attemptId,
      digest,
      state: 'reserved',
    };
  }
  function collection(reservation: Pick<PrivateEmailSendReservation, 'tenantId' | 'userId'>) {
    const context = tenantStorage.getStore();
    if (
      !reservation.tenantId ||
      reservation.tenantId === SYSTEM_TENANT_ID ||
      context?.tenantId !== reservation.tenantId ||
      context.userId !== reservation.userId
    )
      throw new Error('EMAIL_SEND_JOURNAL_SCOPE_MISMATCH');
    if (!connection.db) throw new Error('EMAIL_SEND_JOURNAL_UNAVAILABLE');
    return connection.db.collection<Record>('private_email_send_journal');
  }
  async function lookup(
    reservation: PrivateEmailSendReservation,
  ): Promise<'absent' | 'pending' | 'sent' | 'conflict'> {
    const entry = record(reservation);
    const prior = await collection(reservation).findOne(
      { _id: entry._id },
      { readPreference: 'primary' },
    );
    if (!prior) return 'absent';
    if (
      prior.userId !== entry.userId ||
      prior.sessionHash !== entry.sessionHash ||
      prior.projectId !== entry.projectId ||
      prior.conversationId !== entry.conversationId ||
      prior.mailboxRevision !== entry.mailboxRevision ||
      prior.digest !== entry.digest
    )
      return 'conflict';
    if (prior.state === 'sent') return 'sent';
    if (prior.state === 'reserved' || prior.state === 'dispatching') return 'pending';
    if (prior.state === 'released') return 'absent';
    throw new Error('EMAIL_SEND_JOURNAL_INVARIANT');
  }
  const rawCompletionFilter = (scope: SendRawCompletionScope) => ({
    tenantId: scope.tenantId,
    userId: scope.userId,
    sessionHash: createHash('sha256').update(scope.sessionId).digest('hex'),
    projectId: scope.projectId,
    conversationId: scope.conversationId,
    mailboxId: scope.mailboxId,
    mailboxRevision: scope.mailboxRevision,
    attemptId: scope.nativeAttemptId,
    state: 'sent' as const,
    workSessionBindings: {
      $elemMatch: {
        operationId: scope.operationId,
        attemptId: scope.attemptId,
        toolCallId: scope.toolCallId,
        nativeAttemptId: scope.nativeAttemptId,
        evidenceRef: scope.evidenceRef,
        'workScope.workId': scope.workId,
        'workScope.argumentsDigest': scope.argumentsDigest,
      },
    },
  });
  const rawCompletionIdentity = (scope: SendRawCompletionScope) => ({
    'workSessionRawCompletion.workId': scope.workId,
    'workSessionRawCompletion.argumentsDigest': scope.argumentsDigest,
    'workSessionRawCompletion.outcomeEvidenceRef': scope.evidenceRef,
  });
  const validateRawCompletionScope = (
    scope: Pick<SendRawCompletionScope, 'workId' | 'argumentsDigest'>,
  ) => {
    if (
      typeof scope.workId !== 'string' ||
      !scope.workId ||
      scope.workId.length > 256 ||
      scope.workId.trim() !== scope.workId ||
      /\p{Cc}/u.test(scope.workId) ||
      !/^[0-9a-f]{64}$/.test(scope.argumentsDigest)
    )
      throw new Error('EMAIL_SEND_WORK_SESSION_EVIDENCE_SCOPE_INVALID');
  };

  const journal: PrivateEmailSendJournal = {
    lookup,
    async armGrant(reservation, grant) {
      validateGrant(grant);
      const result = await collection(reservation).updateOne(
        { ...record(reservation), grant: { $exists: false } },
        { $set: { grant, grantConsumed: false } },
        { writeConcern },
      );
      if (result.modifiedCount !== 1) throw new Error('EMAIL_SEND_JOURNAL_CONFLICT');
    },
    async consumeGrant(reservation, grant) {
      validateGrant(grant);
      const result = await collection(reservation).updateOne(
        {
          ...record(reservation),
          state: 'dispatching',
          'grant.ticketHash': grant.ticketHash,
          'grant.mimeHash': grant.mimeHash,
          'grant.sessionHash': grant.sessionHash,
          'grant.envelopeHash': grant.envelopeHash,
          'grant.expiresAt': grant.expiresAt,
          grantConsumed: false,
          $expr: { $gt: ['$grant.expiresAt', '$$NOW'] },
        },
        { $set: { grantConsumed: true } },
        { writeConcern },
      );
      return result.modifiedCount === 1;
    },
    async reserve(
      reservation: PrivateEmailSendReservation,
    ): Promise<'acquired' | 'pending' | 'sent' | 'conflict'> {
      const entry = record(reservation);
      const db = collection(reservation);
      try {
        await db.insertOne(entry, { writeConcern });
        return 'acquired';
      } catch (error) {
        if (!(error instanceof Error) || !('code' in error) || error.code !== 11000) throw error;
      }
      const state = await lookup(reservation);
      if (state !== 'absent') return state;
      const previous = await db.findOne(
        { _id: entry._id, state: 'released' },
        { readPreference: 'primary' },
      );
      if (!previous) return 'pending';
      if (
        previous.userId !== entry.userId ||
        previous.sessionHash !== entry.sessionHash ||
        previous.projectId !== entry.projectId ||
        previous.conversationId !== entry.conversationId ||
        previous.mailboxRevision !== entry.mailboxRevision ||
        previous.digest !== entry.digest
      )
        return 'conflict';
      if (
        previous.attemptHistory !== undefined &&
        (!Array.isArray(previous.attemptHistory) ||
          previous.attemptHistory.some(
            (attempt) =>
              !attempt ||
              typeof attempt.attemptId !== 'string' ||
              !attempt.attemptId ||
              attempt.state !== 'released',
          ))
      )
        throw new Error('EMAIL_SEND_JOURNAL_INVARIANT');
      if ((previous.attemptHistory?.length ?? 0) >= MAX_RELEASED_EMAIL_SEND_ATTEMPTS)
        throw new Error('EMAIL_SEND_ATTEMPT_HISTORY_LIMIT');
      if (
        previous.attemptId === entry.attemptId ||
        previous.attemptHistory?.some((attempt) => attempt.attemptId === entry.attemptId)
      )
        return 'conflict';
      const result = await db.updateOne(
        previous,
        {
          $set: { state: 'reserved', attemptId: entry.attemptId },
          $addToSet: {
            attemptHistory: { attemptId: previous.attemptId, state: 'released' },
          },
          $unset: { grant: '', grantConsumed: '', sealedIntent: '', draftKey: '' },
        },
        { writeConcern },
      );
      return result.modifiedCount === 1 ? 'acquired' : 'pending';
    },
    async readIntent(reservation) {
      const entry = record(reservation);
      const stored = await collection(reservation).findOne(
        { ...entry, state: 'dispatching' },
        { projection: { sealedIntent: 1 }, readPreference: 'primary' },
      );
      return stored?.sealedIntent ?? null;
    },
    async markDispatch(
      reservation: PrivateEmailSendReservation,
      sealedIntent?: string,
      draftKey?: string,
    ): Promise<void> {
      if (sealedIntent !== undefined && (typeof sealedIntent !== 'string' || !sealedIntent))
        throw new Error('EMAIL_SEND_INTENT_INVALID');
      if (draftKey !== undefined && !/^[a-f0-9]{64}$/.test(draftKey))
        throw new Error('EMAIL_RECEIPT_KEY_INVALID');
      const entry = record(reservation);
      const result = await collection(reservation).updateOne(
        entry,
        {
          $set: {
            state: 'dispatching',
            ...(sealedIntent !== undefined && { sealedIntent }),
            ...(draftKey !== undefined && { draftKey }),
          },
        },
        { writeConcern },
      );
      if (result.modifiedCount !== 1) throw new Error('EMAIL_SEND_JOURNAL_CONFLICT');
    },
    async listDraftSent(scope, draftKey) {
      if (
        !scope.tenantId ||
        !scope.userId ||
        !scope.conversationId ||
        !scope.mailboxId ||
        !Number.isSafeInteger(scope.mailboxRevision) ||
        scope.mailboxRevision < 1 ||
        !/^[a-f0-9]{64}$/.test(draftKey)
      )
        throw new Error('EMAIL_RECEIPT_SCOPE_INVALID');
      const db = collection(scope);
      receiptIndexReady ??= db.createIndex(
        { tenantId: 1, userId: 1, mailboxId: 1, conversationId: 1, draftKey: 1, state: 1 },
        { name: 'email_draft_receipts' },
      );
      try {
        await receiptIndexReady;
      } catch (error) {
        receiptIndexReady = undefined;
        throw error;
      }
      const rows = await db
        .find(
          { ...scope, draftKey, state: 'sent', sentCopy: { $exists: true } },
          { projection: { sentCopy: 1 }, readPreference: 'primary' },
        )
        .sort({ _id: 1 })
        .limit(100)
        .toArray();
      return rows.map((row) => privateEmailSentReferenceSchema.parse(row.sentCopy));
    },
    async complete(reservation, sentCopy) {
      const copy = privateEmailSentReferenceSchema.safeParse(sentCopy);
      const entry = record(reservation);
      const result = await collection(reservation).updateOne(
        { ...entry, state: 'dispatching' },
        { $set: { state: 'sent', ...(copy.success ? { sentCopy: copy.data } : {}) } },
        { writeConcern },
      );
      if (result.modifiedCount !== 1) throw new Error('EMAIL_SEND_JOURNAL_CONFLICT');
    },
    async readSentEvidence(reservation) {
      const { _id, userId, sessionHash, projectId, conversationId, mailboxRevision, digest } =
        record(reservation);
      const stored = await collection(reservation).findOne(
        {
          _id,
          userId,
          sessionHash,
          projectId,
          conversationId,
          mailboxRevision,
          digest,
          state: 'sent',
        },
        { readPreference: 'primary', projection: { attemptId: 1, sealedIntent: 1, sentCopy: 1 } },
      );
      if (!stored) return null;
      const copy = privateEmailSentReferenceSchema.safeParse(stored.sentCopy);
      return {
        attemptId: stored.attemptId,
        ...(typeof stored.sealedIntent === 'string' && { sealedIntent: stored.sealedIntent }),
        ...(copy.success && { sentCopy: copy.data }),
      };
    },
    async readAttemptEvidence(reservation) {
      const entry = record(reservation);
      const stored = await collection(reservation).findOne(
        {
          _id: entry._id,
          tenantId: entry.tenantId,
          userId: entry.userId,
          sessionHash: entry.sessionHash,
          projectId: entry.projectId,
          conversationId: entry.conversationId,
          mailboxRevision: entry.mailboxRevision,
          digest: entry.digest,
        },
        {
          readPreference: 'primary',
          projection: { operationId: 1, attemptId: 1, state: 1, attemptHistory: 1 },
        },
      );
      if (!stored) return null;
      if (stored.attemptId === reservation.attemptId) {
        return {
          operationId: stored.operationId,
          attemptId: stored.attemptId,
          state: stored.state,
        };
      }
      if (stored.attemptHistory !== undefined && !Array.isArray(stored.attemptHistory))
        throw new Error('EMAIL_SEND_JOURNAL_INVARIANT');
      const historical = stored.attemptHistory?.find(
        (attempt) => attempt.attemptId === reservation.attemptId,
      );
      if (!historical) return null;
      if (historical.state !== 'released') throw new Error('EMAIL_SEND_JOURNAL_INVARIANT');
      return {
        operationId: stored.operationId,
        attemptId: historical.attemptId,
        state: historical.state,
      };
    },
    async bindWorkSessionAttempt(reservation, nativeAttemptId) {
      const binding = reservation.workSessionBinding;
      if (!binding) return null;
      if (binding.workScope) validateRawCompletionScope(binding.workScope);
      if (
        typeof nativeAttemptId !== 'string' ||
        !nativeAttemptId ||
        nativeAttemptId.length > 256 ||
        nativeAttemptId.trim() !== nativeAttemptId ||
        /\p{Cc}/u.test(nativeAttemptId)
      )
        throw new Error('EMAIL_SEND_WORK_SESSION_BINDING_INVALID');
      const entry = record(reservation);
      const { state: _state, attemptId: _attemptId, ...identity } = entry;
      const db = collection(reservation);
      workSessionBindingIndexReady ??= db.createIndex(
        {
          tenantId: 1,
          userId: 1,
          'workSessionBindings.operationId': 1,
          'workSessionBindings.attemptId': 1,
          'workSessionBindings.toolCallId': 1,
        },
        {
          name: 'email_send_work_session_binding',
          unique: true,
          partialFilterExpression: { workSessionBindings: { $exists: true } },
        },
      );
      try {
        await workSessionBindingIndexReady;
      } catch (error) {
        workSessionBindingIndexReady = undefined;
        throw error;
      }
      const key = {
        operationId: binding.operationId,
        attemptId: binding.attemptId,
        toolCallId: binding.toolCallId,
        nativeAttemptId,
        ...(binding.workScope && { workScope: binding.workScope }),
      };
      const prior = await db.findOne(
        { ...identity, workSessionBindings: { $elemMatch: key } },
        { projection: { workSessionBindings: 1 }, readPreference: 'primary' },
      );
      const priorBinding = prior?.workSessionBindings?.find(
        (item) =>
          item.operationId === key.operationId &&
          item.attemptId === key.attemptId &&
          item.toolCallId === key.toolCallId,
      );
      if (priorBinding) return priorBinding.evidenceRef;

      const conflicts = await db.findOne(
        {
          tenantId: reservation.tenantId,
          userId: reservation.userId,
          workSessionBindings: {
            $elemMatch: {
              $or: [
                { operationId: key.operationId },
                { attemptId: key.attemptId },
                { toolCallId: key.toolCallId },
              ],
            },
          },
        },
        { projection: { _id: 1 }, readPreference: 'primary' },
      );
      if (conflicts) return null;

      const sourceAttempt = await db.findOne(
        {
          ...identity,
          $or: [{ attemptId: nativeAttemptId }, { 'attemptHistory.attemptId': nativeAttemptId }],
        },
        { projection: { attemptId: 1, attemptHistory: 1 }, readPreference: 'primary' },
      );
      if (!sourceAttempt) return null;

      const evidenceRef = `private-email-send:v1:${randomUUID()}`;
      let added: { modifiedCount: number };
      try {
        added = await db.updateOne(
          {
            ...identity,
            workSessionBindings: {
              $not: {
                $elemMatch: {
                  $or: [
                    { operationId: key.operationId },
                    { attemptId: key.attemptId },
                    { toolCallId: key.toolCallId },
                  ],
                },
              },
            },
          },
          { $addToSet: { workSessionBindings: { ...key, evidenceRef } } },
          { writeConcern },
        );
      } catch (error) {
        if (error !== null && typeof error === 'object' && 'code' in error && error.code === 11000)
          return null;
        throw error;
      }
      if (added.modifiedCount === 1) return evidenceRef;

      const raced = await db.findOne(
        { ...identity, workSessionBindings: { $elemMatch: key } },
        { projection: { workSessionBindings: 1 }, readPreference: 'primary' },
      );
      const racedBinding = raced?.workSessionBindings?.find(
        (item) =>
          item.operationId === key.operationId &&
          item.attemptId === key.attemptId &&
          item.toolCallId === key.toolCallId,
      );
      return racedBinding?.evidenceRef ?? null;
    },
    async readWorkSessionEvidence(scope) {
      if (scope.workScope) validateRawCompletionScope(scope.workScope);
      const bindingIds = [scope.operationId, scope.attemptId, scope.toolCallId];
      if (
        bindingIds.some(
          (id) =>
            typeof id !== 'string' ||
            !id ||
            id.length > 256 ||
            id.trim() !== id ||
            /\p{Cc}/u.test(id),
        ) ||
        typeof scope.evidenceRef !== 'string' ||
        !/^private-email-send:v1:[0-9a-f-]{36}$/.test(scope.evidenceRef) ||
        !scope.tenantId ||
        !scope.userId ||
        !/^[a-f0-9]{64}$/.test(scope.sessionId) ||
        (scope.projectId !== null &&
          (!scope.projectId || scope.projectId.trim() !== scope.projectId)) ||
        !scope.conversationId ||
        !scope.mailboxId ||
        typeof scope.nativeAttemptId !== 'string' ||
        !scope.nativeAttemptId ||
        scope.nativeAttemptId.length > 256 ||
        scope.nativeAttemptId.trim() !== scope.nativeAttemptId ||
        /\p{Cc}/u.test(scope.nativeAttemptId) ||
        !Number.isSafeInteger(scope.mailboxRevision) ||
        scope.mailboxRevision < 1
      )
        throw new Error('EMAIL_SEND_WORK_SESSION_EVIDENCE_SCOPE_INVALID');
      const { tenantId, userId, sessionId, projectId, conversationId, mailboxId, mailboxRevision } =
        scope;
      const stored = await collection({ tenantId, userId }).findOne(
        {
          tenantId,
          userId,
          sessionHash: createHash('sha256').update(sessionId).digest('hex'),
          projectId,
          conversationId,
          mailboxId,
          mailboxRevision,
          workSessionBindings: {
            $elemMatch: {
              operationId: scope.operationId,
              attemptId: scope.attemptId,
              toolCallId: scope.toolCallId,
              nativeAttemptId: scope.nativeAttemptId,
              evidenceRef: scope.evidenceRef,
              ...(scope.workScope && {
                'workScope.workId': scope.workScope.workId,
                'workScope.argumentsDigest': scope.workScope.argumentsDigest,
              }),
            },
          },
        },
        {
          projection: { operationId: 1, attemptId: 1, state: 1, attemptHistory: 1 },
          readPreference: 'primary',
        },
      );
      if (!stored) return null;
      if (stored.attemptId === scope.nativeAttemptId) {
        return {
          operationId: scope.operationId,
          attemptId: scope.attemptId,
          toolCallId: scope.toolCallId,
          nativeOperationId: stored.operationId,
          nativeAttemptId: scope.nativeAttemptId,
          state: stored.state,
        };
      }
      if (stored.attemptHistory !== undefined && !Array.isArray(stored.attemptHistory))
        throw new Error('EMAIL_SEND_JOURNAL_INVARIANT');
      const historical = stored.attemptHistory?.find(
        (item) => item.attemptId === scope.nativeAttemptId,
      );
      if (!historical) return null;
      if (historical.state !== 'released') throw new Error('EMAIL_SEND_JOURNAL_INVARIANT');
      return {
        operationId: scope.operationId,
        attemptId: scope.attemptId,
        toolCallId: scope.toolCallId,
        nativeOperationId: stored.operationId,
        nativeAttemptId: scope.nativeAttemptId,
        state: historical.state,
      };
    },
    async resolveWorkSessionEvidence(scope) {
      const bindingIds = [scope.operationId, scope.attemptId, scope.toolCallId];
      if (
        bindingIds.some(
          (id) =>
            typeof id !== 'string' ||
            !id ||
            id.length > 256 ||
            id.trim() !== id ||
            /\p{Cc}/u.test(id),
        ) ||
        !scope.tenantId ||
        !scope.userId ||
        !/^[a-f0-9]{64}$/.test(scope.sessionId) ||
        (scope.projectId !== null &&
          (!scope.projectId || scope.projectId.trim() !== scope.projectId)) ||
        !scope.conversationId ||
        !scope.mailboxId ||
        !Number.isSafeInteger(scope.mailboxRevision) ||
        scope.mailboxRevision < 1
      )
        throw new Error('EMAIL_SEND_WORK_SESSION_EVIDENCE_SCOPE_INVALID');
      const { tenantId, userId, sessionId, projectId, conversationId, mailboxId, mailboxRevision } =
        scope;
      const stored = await collection({ tenantId, userId }).findOne(
        {
          tenantId,
          userId,
          sessionHash: createHash('sha256').update(sessionId).digest('hex'),
          projectId,
          conversationId,
          mailboxId,
          mailboxRevision,
          workSessionBindings: {
            $elemMatch: {
              operationId: scope.operationId,
              attemptId: scope.attemptId,
              toolCallId: scope.toolCallId,
            },
          },
        },
        {
          projection: {
            operationId: 1,
            attemptId: 1,
            state: 1,
            attemptHistory: 1,
            workSessionBindings: 1,
          },
          readPreference: 'primary',
        },
      );
      const binding = stored?.workSessionBindings?.find(
        (item) =>
          item.operationId === scope.operationId &&
          item.attemptId === scope.attemptId &&
          item.toolCallId === scope.toolCallId,
      );
      if (!stored || !binding) return null;
      let state: PrivateEmailSendWorkSessionEvidence['state'];
      if (stored.attemptId === binding.nativeAttemptId) state = stored.state;
      else {
        if (stored.attemptHistory !== undefined && !Array.isArray(stored.attemptHistory))
          throw new Error('EMAIL_SEND_JOURNAL_INVARIANT');
        const historical = stored.attemptHistory?.find(
          (item) => item.attemptId === binding.nativeAttemptId,
        );
        if (!historical || historical.state !== 'released')
          throw new Error('EMAIL_SEND_JOURNAL_INVARIANT');
        state = historical.state;
      }
      return {
        operationId: binding.operationId,
        attemptId: binding.attemptId,
        toolCallId: binding.toolCallId,
        nativeOperationId: stored.operationId,
        nativeAttemptId: binding.nativeAttemptId,
        evidenceRef: binding.evidenceRef,
        state,
      };
    },
    async releaseBeforeDispatch(reservation: PrivateEmailSendReservation): Promise<void> {
      const entry = record(reservation);
      const result = await collection(reservation).updateOne(
        entry,
        {
          $set: { state: 'released' },
          $addToSet: { attemptHistory: { attemptId: entry.attemptId, state: 'released' } },
        },
        { writeConcern },
      );
      if (result.modifiedCount !== 1) throw new Error('EMAIL_SEND_JOURNAL_CONFLICT');
    },
    async recordWorkSessionRawCompletion(scope) {
      validateRawCompletionScope(scope);
      const outcome = await journal.readWorkSessionEvidence(scope);
      if (outcome?.state !== 'sent') return null;
      const filter = rawCompletionFilter(scope);
      const db = collection(scope);
      const rawEvidenceRef = `private-email-send-raw:v1:${randomUUID()}`;
      const result = await db.updateOne(
        { ...filter, workSessionRawCompletion: { $exists: false } },
        {
          $set: {
            workSessionRawCompletion: {
              outcomeEvidenceRef: scope.evidenceRef,
              workId: scope.workId,
              argumentsDigest: scope.argumentsDigest,
              rawEvidenceRef,
            },
          },
        },
        { writeConcern },
      );
      if (result.modifiedCount === 1) return rawEvidenceRef;
      const existing = await db.findOne(
        { ...filter, ...rawCompletionIdentity(scope) },
        { projection: { workSessionRawCompletion: 1 }, readPreference: 'primary' },
      );
      return existing?.workSessionRawCompletion?.rawEvidenceRef ?? null;
    },
    async readWorkSessionRawCompletion(scope, rawEvidenceRef) {
      validateRawCompletionScope(scope);
      if (!/^private-email-send-raw:v1:[0-9a-f-]{36}$/.test(rawEvidenceRef)) return false;
      const outcome = await journal.readWorkSessionEvidence(scope);
      if (outcome?.state !== 'sent') return false;
      return !!(await collection(scope).findOne(
        {
          ...rawCompletionFilter(scope),
          ...rawCompletionIdentity(scope),
          'workSessionRawCompletion.rawEvidenceRef': rawEvidenceRef,
        },
        { projection: { _id: 1 }, readPreference: 'primary' },
      ));
    },
    /** Only the winning caller may invoke this before it has called the provider. */
    async cancelBeforeProviderCall(reservation: PrivateEmailSendReservation): Promise<void> {
      const entry = record(reservation);
      const result = await collection(reservation).updateOne(
        { ...entry, state: 'dispatching', grantConsumed: { $ne: true } },
        {
          $set: { state: 'released' },
          $addToSet: { attemptHistory: { attemptId: entry.attemptId, state: 'released' } },
        },
        { writeConcern },
      );
      if (result.modifiedCount !== 1) throw new Error('EMAIL_SEND_JOURNAL_CONFLICT');
    },
  };
  return journal;
}

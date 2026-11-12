import { createHash } from 'node:crypto';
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
};

export type PrivateEmailSendReceipt = { folder: string; uid: string; uidValidity: string };

type LookupResult =
  | { status: 'absent' }
  | { status: 'pending' }
  | { status: 'conflict' }
  | { status: 'sent_without_receipt' }
  | { status: 'sent'; receipt: PrivateEmailSendReceipt };
type ReserveResult =
  | { status: 'acquired' }
  | { status: 'pending' }
  | { status: 'conflict' }
  | { status: 'sent_without_receipt' }
  | { status: 'sent'; receipt: PrivateEmailSendReceipt };

type Record = Omit<PrivateEmailSendReservation, 'sessionId'> & {
  _id: string;
  sessionHash: string;
  state: 'reserved' | 'dispatching' | 'sent' | 'released';
  receipt?: PrivateEmailSendReceipt;
  grant?: PrivateEmailSendGrant;
  grantConsumed?: boolean;
  sealedIntent?: string;
};

export type PrivateEmailSendGrant = {
  ticketHash: string;
  mimeHash: string;
  sessionHash: string;
  envelopeHash: string;
  expiresAt: Date;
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
  lookup: (reservation: PrivateEmailSendReservation) => Promise<LookupResult>;
  reserve: (reservation: PrivateEmailSendReservation) => Promise<ReserveResult>;
  markDispatch: (reservation: PrivateEmailSendReservation, sealedIntent?: string) => Promise<void>;
  /** Null means no intent was persisted; storage failures propagate. */
  readIntent: (reservation: PrivateEmailSendReservation) => Promise<string | null>;
  complete: (
    reservation: PrivateEmailSendReservation,
    receipt: PrivateEmailSendReceipt,
  ) => Promise<void>;
  releaseBeforeDispatch: (reservation: PrivateEmailSendReservation) => Promise<void>;
  cancelBeforeProviderCall: (reservation: PrivateEmailSendReservation) => Promise<void>;
};

/** Durable deduplication only; callers must separately enforce current authorization and approval. */
export function createPrivateEmailSendJournal(connection: Connection): PrivateEmailSendJournal {
  const writeConcern = { w: 'majority' as const };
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
  function validateReceipt(receipt: PrivateEmailSendReceipt) {
    if (
      !receipt ||
      typeof receipt !== 'object' ||
      Object.keys(receipt).sort().join(',') !== 'folder,uid,uidValidity' ||
      typeof receipt.folder !== 'string' ||
      !receipt.folder ||
      receipt.folder.length > 1024 ||
      /\p{Cc}/u.test(receipt.folder) ||
      typeof receipt.uid !== 'string' ||
      !/^[1-9][0-9]{0,9}$/.test(receipt.uid) ||
      Number(receipt.uid) > 0xffffffff ||
      typeof receipt.uidValidity !== 'string' ||
      !/^[1-9][0-9]{0,9}$/.test(receipt.uidValidity) ||
      Number(receipt.uidValidity) > 0xffffffff
    )
      throw new Error('EMAIL_SEND_RECEIPT_INVALID');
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
  function collection(reservation: PrivateEmailSendReservation) {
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
  async function lookup(reservation: PrivateEmailSendReservation): Promise<LookupResult> {
    const entry = record(reservation);
    const prior = await collection(reservation).findOne(
      { _id: entry._id },
      { readPreference: 'primary' },
    );
    if (!prior) return { status: 'absent' };
    if (
      prior.userId !== entry.userId ||
      prior.sessionHash !== entry.sessionHash ||
      prior.projectId !== entry.projectId ||
      prior.conversationId !== entry.conversationId ||
      prior.mailboxRevision !== entry.mailboxRevision ||
      prior.digest !== entry.digest
    )
      return { status: 'conflict' };
    if (prior.state === 'sent') {
      if (!prior.receipt) return { status: 'sent_without_receipt' };
      validateReceipt(prior.receipt);
      return { status: 'sent', receipt: prior.receipt };
    }
    if (prior.state === 'reserved' || prior.state === 'dispatching') return { status: 'pending' };
    if (prior.state === 'released') return { status: 'absent' };
    throw new Error('EMAIL_SEND_JOURNAL_INVARIANT');
  }
  return {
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
    async reserve(reservation: PrivateEmailSendReservation): Promise<ReserveResult> {
      const entry = record(reservation);
      const db = collection(reservation);
      try {
        await db.insertOne(entry, { writeConcern });
        return { status: 'acquired' };
      } catch (error) {
        if (!(error instanceof Error) || !('code' in error) || error.code !== 11000) throw error;
      }
      const state = await lookup(reservation);
      if (
        state.status === 'sent' ||
        state.status === 'pending' ||
        state.status === 'conflict' ||
        state.status === 'sent_without_receipt'
      )
        return state;
      const previous = await db.findOne(
        { _id: entry._id, state: 'released' },
        { readPreference: 'primary' },
      );
      if (!previous) return { status: 'pending' };
      if (
        previous.userId !== entry.userId ||
        previous.sessionHash !== entry.sessionHash ||
        previous.projectId !== entry.projectId ||
        previous.conversationId !== entry.conversationId ||
        previous.mailboxRevision !== entry.mailboxRevision ||
        previous.digest !== entry.digest
      )
        return { status: 'conflict' };
      const result = await db.updateOne(
        previous,
        {
          $set: { state: 'reserved', attemptId: entry.attemptId },
          $unset: { grant: '', grantConsumed: '', sealedIntent: '' },
        },
        { writeConcern },
      );
      return result.modifiedCount === 1 ? { status: 'acquired' } : { status: 'pending' };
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
    ): Promise<void> {
      if (sealedIntent !== undefined && (typeof sealedIntent !== 'string' || !sealedIntent))
        throw new Error('EMAIL_SEND_INTENT_INVALID');
      const entry = record(reservation);
      const result = await collection(reservation).updateOne(
        entry,
        { $set: { state: 'dispatching', ...(sealedIntent !== undefined && { sealedIntent }) } },
        { writeConcern },
      );
      if (result.modifiedCount !== 1) throw new Error('EMAIL_SEND_JOURNAL_CONFLICT');
    },
    async complete(
      reservation: PrivateEmailSendReservation,
      receipt: PrivateEmailSendReceipt,
    ): Promise<void> {
      validateReceipt(receipt);
      const entry = record(reservation);
      const result = await collection(reservation).updateOne(
        { ...entry, state: 'dispatching' },
        { $set: { state: 'sent', receipt: { ...receipt } } },
        { writeConcern },
      );
      if (result.modifiedCount !== 1) throw new Error('EMAIL_SEND_JOURNAL_CONFLICT');
    },
    async releaseBeforeDispatch(reservation: PrivateEmailSendReservation): Promise<void> {
      const result = await collection(reservation).updateOne(
        record(reservation),
        { $set: { state: 'released' } },
        { writeConcern },
      );
      if (result.modifiedCount !== 1) throw new Error('EMAIL_SEND_JOURNAL_CONFLICT');
    },
    /** Only the winning caller may invoke this before it has called the provider. */
    async cancelBeforeProviderCall(reservation: PrivateEmailSendReservation): Promise<void> {
      const entry = record(reservation);
      const result = await collection(reservation).updateOne(
        { ...entry, state: 'dispatching', grantConsumed: { $ne: true } },
        { $set: { state: 'released' } },
        { writeConcern },
      );
      if (result.modifiedCount !== 1) throw new Error('EMAIL_SEND_JOURNAL_CONFLICT');
    },
  };
}

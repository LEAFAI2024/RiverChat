import { createHash } from 'node:crypto';
import type { Connection } from 'mongoose';
import { SYSTEM_TENANT_ID, tenantStorage } from '~/config/tenantContext';

export type PrivateDraftReservation = {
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
  previous?: PrivateDraftReceipt;
};

export type PrivateDraftReceipt = { uid: number; uidValidity: number; folder?: string };

export type PrivateDraftFileBinding = {
  fileId: string;
  version: string;
  sha256: string;
  size: number;
};

type ReservationResult =
  | { status: 'acquired' | 'conflict' | 'pending' }
  | { status: 'saved'; draft: PrivateDraftReceipt };

type JournalRecord = Omit<PrivateDraftReservation, 'sessionId'> & {
  _id: string;
  sessionHash: string;
  state: 'pending' | 'dispatched' | 'saved';
  dispatchMode?: 'grant';
  fileBindings?: PrivateDraftFileBinding[];
  draft?: PrivateDraftReceipt;
  grant?: PrivateDraftGrant;
  activeDraftKey?: string;
};

/** Digests only: neither the bearer secret nor message content is persisted. */
export type PrivateDraftGrant = {
  ticketHash: string;
  mimeHash: string;
  sessionHash: string;
  expiresAt: Date;
};

export type PrivateDraftJournal = {
  reserve: (
    reservation: PrivateDraftReservation,
    fileBindings?: PrivateDraftFileBinding[],
  ) => Promise<ReservationResult>;
  complete: (reservation: PrivateDraftReservation, draft: PrivateDraftReceipt) => Promise<void>;
  releaseBeforeDispatch: (reservation: PrivateDraftReservation) => Promise<void>;
};

type PrivateDraftDispatchJournal = PrivateDraftJournal & {
  armDispatch: (reservation: PrivateDraftReservation, grant: PrivateDraftGrant) => Promise<void>;
  consumeDispatch: (
    reservation: PrivateDraftReservation,
    grant: PrivateDraftGrant,
    fileBindings?: PrivateDraftFileBinding[],
  ) => Promise<boolean>;
  readPendingFileBindings: (
    reservation: PrivateDraftReservation,
  ) => Promise<PrivateDraftFileBinding[] | null>;
};

/** The built-in unique _id index arbitrates concurrent writes before provider dispatch. */
export function createPrivateDraftJournal(connection: Connection): PrivateDraftDispatchJournal {
  const writeConcern = { w: 'majority' as const };
  let updateIdentityIndex: Promise<string> | undefined;

  function collectionFor(reservation: PrivateDraftReservation) {
    const { tenantId, userId } = reservation;
    const context = tenantStorage.getStore();
    if (
      !tenantId ||
      !userId ||
      tenantId === SYSTEM_TENANT_ID ||
      context?.tenantId !== tenantId ||
      context.userId !== userId
    ) {
      throw new Error('EMAIL_DRAFT_JOURNAL_SCOPE_MISMATCH');
    }
    if (!connection.db) throw new Error('EMAIL_DRAFT_JOURNAL_UNAVAILABLE');
    return connection.db.collection<JournalRecord>('private_email_draft_journal');
  }

  function key({ tenantId, mailboxId, operationId }: PrivateDraftReservation): string {
    return JSON.stringify([tenantId, mailboxId, operationId]);
  }

  function pending(reservation: PrivateDraftReservation): JournalRecord {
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
    return {
      _id: key(reservation),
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
      state: 'pending',
      dispatchMode: 'grant',
      ...(reservation.previous && {
        activeDraftKey: JSON.stringify([
          tenantId,
          mailboxId,
          reservation.previous.uidValidity,
          reservation.previous.uid,
        ]),
      }),
    };
  }

  async function ensureUpdateIdentityIndex(collection: ReturnType<typeof collectionFor>) {
    updateIdentityIndex ??= collection.createIndex(
      { activeDraftKey: 1 },
      { unique: true, sparse: true, name: 'private_email_draft_active_identity_unique' },
    );
    try {
      await updateIdentityIndex;
    } catch (error) {
      updateIdentityIndex = undefined;
      throw error;
    }
  }

  function pendingFilter(reservation: PrivateDraftReservation) {
    return pending(reservation);
  }

  return {
    async reserve(reservation, fileBindings = []) {
      if (!validFileBindings(fileBindings)) throw new Error('EMAIL_DRAFT_FILE_BINDING_INVALID');
      const collection = collectionFor(reservation);
      if (reservation.previous) await ensureUpdateIdentityIndex(collection);
      const record = {
        ...pending(reservation),
        fileBindings: fileBindings.map((binding) => ({ ...binding })),
      };
      try {
        await collection.insertOne(record, { writeConcern });
        return { status: 'acquired' };
      } catch (error) {
        if (!(error instanceof Error) || !('code' in error) || error.code !== 11000) throw error;
      }
      const prior = await collection.findOne({ _id: record._id }, { readPreference: 'primary' });
      // A competing attempt may have released its reservation. Require a fresh retry to acquire.
      // A duplicate activeDraftKey owned by another operation is also pending: the old UID is busy.
      if (!prior) return { status: 'pending' };
      if (
        prior.userId !== record.userId ||
        prior.sessionHash !== record.sessionHash ||
        prior.projectId !== record.projectId ||
        prior.conversationId !== record.conversationId ||
        prior.mailboxRevision !== record.mailboxRevision ||
        prior.dispatchMode !== record.dispatchMode ||
        prior.digest !== record.digest ||
        JSON.stringify(prior.fileBindings) !== JSON.stringify(record.fileBindings)
      ) {
        return { status: 'conflict' };
      }
      if (prior.state === 'pending' || prior.state === 'dispatched') return { status: 'pending' };
      if (prior.state !== 'saved' || !prior.draft) {
        throw new Error('EMAIL_DRAFT_JOURNAL_INVARIANT');
      }
      return { status: 'saved', draft: prior.draft };
    },
    async readPendingFileBindings(reservation) {
      const record = await collectionFor(reservation).findOne(pendingFilter(reservation), {
        projection: { fileBindings: 1 },
        readPreference: 'primary',
      });
      if (!record || !validFileBindings(record.fileBindings)) return null;
      return record.fileBindings.map((binding) => ({ ...binding }));
    },
    async complete(reservation, draft) {
      const result = await collectionFor(reservation).updateOne(
        {
          ...pendingFilter(reservation),
          state: 'dispatched',
        },
        {
          $set: {
            state: 'saved',
            draft: {
              uid: draft.uid,
              uidValidity: draft.uidValidity,
              ...(draft.folder && { folder: draft.folder }),
            },
          },
          $unset: { activeDraftKey: '' },
        },
        { writeConcern },
      );
      if (result.modifiedCount !== 1) throw new Error('EMAIL_DRAFT_JOURNAL_CONFLICT');
    },
    async releaseBeforeDispatch(reservation) {
      const result = await collectionFor(reservation).deleteOne(pendingFilter(reservation), {
        writeConcern,
      });
      if (result.deletedCount !== 1) throw new Error('EMAIL_DRAFT_JOURNAL_CONFLICT');
    },
    async armDispatch(reservation, grant) {
      if (!validGrant(grant) || grant.expiresAt.getTime() <= Date.now()) {
        throw new Error('EMAIL_DRAFT_GRANT_INVALID');
      }
      const result = await collectionFor(reservation).updateOne(
        { ...pendingFilter(reservation), grant: { $exists: false } },
        { $set: { grant } },
        { writeConcern },
      );
      if (result.modifiedCount !== 1) throw new Error('EMAIL_DRAFT_JOURNAL_CONFLICT');
    },
    async consumeDispatch(reservation, grant, fileBindings = []) {
      if (!validGrant(grant) || !validFileBindings(fileBindings)) return false;
      const result = await collectionFor(reservation).updateOne(
        {
          ...pendingFilter(reservation),
          fileBindings,
          'grant.ticketHash': grant.ticketHash,
          'grant.mimeHash': grant.mimeHash,
          'grant.sessionHash': grant.sessionHash,
          'grant.expiresAt': grant.expiresAt,
          $expr: { $gt: ['$grant.expiresAt', '$$NOW'] },
        },
        { $set: { state: 'dispatched' }, $unset: { grant: '' } },
        { writeConcern },
      );
      return result.modifiedCount === 1;
    },
  };
}

function validFileBindings(value: unknown): value is PrivateDraftFileBinding[] {
  if (!Array.isArray(value) || value.length > 10) return false;
  const ids = new Set<string>();
  return value.every((item) => {
    if (
      !item ||
      typeof item !== 'object' ||
      Object.keys(item).sort().join(',') !== 'fileId,sha256,size,version'
    )
      return false;
    const { fileId, version, sha256, size } = item as PrivateDraftFileBinding;
    if (
      typeof fileId !== 'string' ||
      !fileId ||
      fileId.length > 256 ||
      fileId.trim() !== fileId ||
      /\p{Cc}/u.test(fileId) ||
      ids.has(fileId)
    )
      return false;
    if (
      typeof version !== 'string' ||
      !version ||
      version.length > 256 ||
      version.trim() !== version ||
      /\p{Cc}/u.test(version)
    )
      return false;
    if (
      typeof sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(sha256) ||
      !Number.isSafeInteger(size) ||
      size < 0
    )
      return false;
    ids.add(fileId);
    return true;
  });
}

function validGrant(grant: PrivateDraftGrant): boolean {
  return (
    grant != null &&
    [grant.ticketHash, grant.mimeHash, grant.sessionHash].every(
      (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value),
    ) &&
    grant.expiresAt instanceof Date &&
    Number.isFinite(grant.expiresAt.getTime())
  );
}

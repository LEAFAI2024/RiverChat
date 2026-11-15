import { createHash } from 'node:crypto';
import type { Connection } from 'mongoose';
import { SYSTEM_TENANT_ID, tenantStorage } from '~/config/tenantContext';

export type DraftReadScope = {
  tenantId: string;
  userId: string;
  sessionId: string;
  projectId: string | null;
  mailboxId: string;
  mailboxRevision: number;
  folder: string;
  uid: number;
  uidValidity: number;
};
export type DraftReadProof = { ticketHash: string; sessionHash: string };
type Record = Omit<DraftReadScope, 'sessionId'> &
  DraftReadProof & {
    _id: string;
    actorSessionHash: string;
    expiresAt: Date;
  };

/** The caller must freshly authorize the owner/project/mailbox at both arm and consume. */
export function createPrivateDraftReadGrantStore(connection: Connection) {
  let ttlIndex: Promise<string> | undefined;
  function collection(scope: DraftReadScope) {
    const context = tenantStorage.getStore();
    if (
      !scope.tenantId ||
      !scope.userId ||
      scope.tenantId === SYSTEM_TENANT_ID ||
      context?.tenantId !== scope.tenantId ||
      context.userId !== scope.userId
    ) {
      throw new Error('EMAIL_DRAFT_READ_SCOPE_MISMATCH');
    }
    if (!connection.db) throw new Error('EMAIL_DRAFT_READ_STORE_UNAVAILABLE');
    return connection.db.collection<Record>('private_email_draft_read_grants');
  }
  function record(scope: DraftReadScope, proof: DraftReadProof) {
    const { sessionId, ...rest } = scope;
    if (
      !sessionId ||
      !/^[a-f0-9]{64}$/.test(proof.ticketHash) ||
      !/^[a-f0-9]{64}$/.test(proof.sessionHash) ||
      !scope.mailboxId ||
      !scope.folder ||
      !Number.isSafeInteger(scope.mailboxRevision) ||
      scope.mailboxRevision < 1 ||
      !Number.isInteger(scope.uid) ||
      scope.uid < 1 ||
      scope.uid > 0xffffffff ||
      !Number.isInteger(scope.uidValidity) ||
      scope.uidValidity < 1 ||
      scope.uidValidity > 0xffffffff
    ) {
      throw new Error('EMAIL_DRAFT_READ_PROOF_INVALID');
    }
    return {
      ...rest,
      ...proof,
      _id: proof.ticketHash,
      actorSessionHash: createHash('sha256').update(sessionId).digest('hex'),
    };
  }
  return {
    async arm(scope: DraftReadScope, proof: DraftReadProof, expiresAt: Date): Promise<void> {
      if (
        !(expiresAt instanceof Date) ||
        !Number.isFinite(expiresAt.getTime()) ||
        expiresAt.getTime() <= Date.now()
      ) {
        throw new Error('EMAIL_DRAFT_READ_PROOF_INVALID');
      }
      const grants = collection(scope);
      ttlIndex ??= grants.createIndex(
        { expiresAt: 1 },
        { expireAfterSeconds: 0, name: 'private_email_draft_read_expiry' },
      );
      try {
        await ttlIndex;
      } catch (error) {
        ttlIndex = undefined;
        throw error;
      }
      await grants.insertOne(
        { ...record(scope, proof), expiresAt },
        { writeConcern: { w: 'majority' } },
      );
    },
    async consume(scope: DraftReadScope, proof: DraftReadProof): Promise<boolean> {
      const result = await collection(scope).deleteOne(
        { ...record(scope, proof), $expr: { $gt: ['$expiresAt', '$$NOW'] } },
        { writeConcern: { w: 'majority' } },
      );
      return result.deletedCount === 1;
    },
    async revoke(scope: DraftReadScope, proof: DraftReadProof): Promise<boolean> {
      const result = await collection(scope).deleteOne(record(scope, proof), {
        writeConcern: { w: 'majority' },
      });
      return result.deletedCount === 1;
    },
  };
}

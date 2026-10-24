import type { Model } from 'mongoose';
import { getTenantId, SYSTEM_TENANT_ID } from '../config/tenantContext';

export interface NotebookDailyOwner {
  readonly id: string;
  readonly role: string;
  readonly tenantId?: string | null;
  readonly provider?: string | null;
  readonly idOnTheSource?: string | null;
  readonly createdAt?: Date | string;
}
interface OwnerRow extends Omit<NotebookDailyOwner, 'id'> {
  _id: { toString(): string };
}
export function createNotebookDailyOwnerMethods(mongoose: typeof import('mongoose')): {
  listNotebookDailyOwners(
    afterId: string | undefined,
    limit: number,
  ): Promise<NotebookDailyOwner[]>;
} {
  return {
    async listNotebookDailyOwners(afterId, limit) {
      if (getTenantId() !== SYSTEM_TENANT_ID)
        throw new Error('NOTEBOOK_DAILY_OWNERS_SYSTEM_REQUIRED');
      if (
        (afterId !== undefined && !mongoose.isObjectIdOrHexString(afterId)) ||
        !Number.isSafeInteger(limit) ||
        limit < 1
      ) {
        throw new Error('NOTEBOOK_DAILY_OWNERS_QUERY_INVALID');
      }
      const User = mongoose.models.User as Model<OwnerRow> | undefined;
      if (!User) throw new Error('NOTEBOOK_DAILY_OWNERS_MODEL_REQUIRED');
      const now = new Date();
      const users = await User.find({
        agentTriggerDeletionStartedAt: { $exists: false },
        role: { $type: 'string', $ne: '' },
        tenantId: { $ne: SYSTEM_TENANT_ID },
        ...(afterId ? { _id: { $gt: afterId } } : {}),
        $or: [{ expiresAt: { $exists: false } }, { expiresAt: null }, { expiresAt: { $gt: now } }],
      })
        .select('_id role tenantId provider idOnTheSource createdAt')
        .sort({ _id: 1 })
        .limit(limit)
        .lean<OwnerRow[]>();
      return users.map((row) => ({
        id: row._id.toString(),
        role: row.role,
        ...(Object.prototype.hasOwnProperty.call(row, 'tenantId')
          ? { tenantId: row.tenantId }
          : {}),
        ...(row.provider !== undefined ? { provider: row.provider } : {}),
        ...(row.idOnTheSource !== undefined ? { idOnTheSource: row.idOnTheSource } : {}),
        ...(row.createdAt !== undefined ? { createdAt: row.createdAt } : {}),
      }));
    },
  };
}

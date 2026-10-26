import type { Model, Types } from 'mongoose';
import { runAsSystem, SYSTEM_TENANT_ID } from '~/config/tenantContext';

export interface UserErasurePrincipal {
  id: string;
  provider: string;
  createdAt: string;
  tenantId?: string;
  idOnTheSource?: string;
}

/** Exact-ID identity proof only; this does not authorize or execute account deletion. */
export function createUserErasurePrincipalReader(
  mongoose: typeof import('mongoose'),
): (id: string) => Promise<UserErasurePrincipal | null> {
  return async (id) => {
    if (!mongoose.isObjectIdOrHexString(id)) throw new Error('USER_ERASURE_PRINCIPAL_INVALID');
    return runAsSystem(async () => {
      const User = mongoose.models.User as
        | Model<{
            _id: Types.ObjectId;
            provider?: string;
            createdAt?: Date;
            tenantId?: string;
            idOnTheSource?: string;
          }>
        | undefined;
      if (!User) throw new Error('USER_ERASURE_PRINCIPAL_STORE_UNAVAILABLE');
      const user = await User.findById(id)
        .select('_id provider createdAt tenantId idOnTheSource')
        .lean()
        .exec();
      if (user === null) return null;
      if (
        typeof user.provider !== 'string' ||
        !user.provider.trim() ||
        !(user.createdAt instanceof Date) ||
        !Number.isFinite(user.createdAt.getTime()) ||
        (user.tenantId !== undefined &&
          (typeof user.tenantId !== 'string' ||
            !user.tenantId.trim() ||
            user.tenantId.trim() !== user.tenantId ||
            user.tenantId === SYSTEM_TENANT_ID))
      ) {
        throw new Error('USER_ERASURE_PRINCIPAL_INVALID');
      }
      return {
        id: user._id.toString(),
        provider: user.provider,
        createdAt: user.createdAt.toISOString(),
        ...(user.tenantId !== undefined && { tenantId: user.tenantId }),
        ...(user.idOnTheSource !== undefined && { idOnTheSource: user.idOnTheSource }),
      };
    });
  };
}

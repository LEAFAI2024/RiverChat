import type { Model } from 'mongoose';
import type { IWorkHandoffDocument } from '~/types/handoff';
import { applyTenantIsolation } from '~/models/plugins/tenantIsolation';
import handoffSchema from '~/schema/handoff';

export function createWorkHandoffModel(
  mongoose: typeof import('mongoose'),
): Model<IWorkHandoffDocument> {
  applyTenantIsolation(handoffSchema);
  return (
    (mongoose.models.WorkHandoff as Model<IWorkHandoffDocument> | undefined) ??
    mongoose.model<IWorkHandoffDocument>('WorkHandoff', handoffSchema)
  );
}

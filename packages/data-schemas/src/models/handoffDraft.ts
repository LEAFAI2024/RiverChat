import type { Model } from 'mongoose';
import type { IWorkHandoffDraftDocument } from '~/types/handoffDraft';
import { applyTenantIsolation } from '~/models/plugins/tenantIsolation';
import handoffDraftSchema from '~/schema/handoffDraft';

export function createWorkHandoffDraftModel(
  mongoose: typeof import('mongoose'),
): Model<IWorkHandoffDraftDocument> {
  applyTenantIsolation(handoffDraftSchema);
  return (
    (mongoose.models.WorkHandoffDraft as Model<IWorkHandoffDraftDocument> | undefined) ??
    mongoose.model<IWorkHandoffDraftDocument>('WorkHandoffDraft', handoffDraftSchema)
  );
}

import { Schema } from 'mongoose';
import type { Model } from 'mongoose';
import { applyTenantIsolation } from '~/models/plugins/tenantIsolation';

export interface PersonalEmailBinding {
  tenantId: string;
  ownerId: string;
  serverKey: string;
  nextcloudUserId: string;
  encryptedCredential: string;
}

const personalEmailBindingSchema = new Schema<PersonalEmailBinding>(
  {
    tenantId: { type: String, required: true },
    ownerId: { type: String, required: true },
    serverKey: { type: String, required: true },
    nextcloudUserId: { type: String, required: true },
    encryptedCredential: { type: String, required: true, select: false },
  },
  { timestamps: true },
);

personalEmailBindingSchema.index({ serverKey: 1, nextcloudUserId: 1 }, { unique: true });
personalEmailBindingSchema.index({ tenantId: 1, ownerId: 1 }, { unique: true });

export function createPersonalEmailBindingModel(
  mongoose: typeof import('mongoose'),
): Model<PersonalEmailBinding> {
  applyTenantIsolation(personalEmailBindingSchema);
  return (
    mongoose.models.PersonalEmailBinding ||
    mongoose.model<PersonalEmailBinding>('PersonalEmailBinding', personalEmailBindingSchema)
  );
}

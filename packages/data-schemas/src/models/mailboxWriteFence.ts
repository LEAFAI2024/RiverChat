import { Schema } from 'mongoose';
import type { Document, Model } from 'mongoose';
import { applyTenantIsolation } from '~/models/plugins/tenantIsolation';

interface MailboxWriteFence extends Document {
  tenantId: string;
  state: 'ready' | 'blocked';
  lockToken?: string;
}

const schema: Schema<MailboxWriteFence> = new Schema({
  tenantId: { type: String, required: true },
  state: { type: String, enum: ['ready', 'blocked'], required: true },
  lockToken: { type: String, select: false },
});
schema.index({ tenantId: 1 }, { unique: true });

/** Readiness must be established by a separate verified cutover, never by this model. */
export function createMailboxWriteFenceModel(
  mongoose: typeof import('mongoose'),
): Model<MailboxWriteFence> {
  applyTenantIsolation(schema);
  return (
    mongoose.models.MailboxWriteFence ||
    mongoose.model<MailboxWriteFence>('MailboxWriteFence', schema)
  );
}

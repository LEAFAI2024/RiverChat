import { Schema, type Model } from 'mongoose';
import type { INotebookDailyLogRevocation } from '../types/notebookDailyLogRevocation';
import { applyTenantIsolation } from './plugins/tenantIsolation';

const schema: Schema<INotebookDailyLogRevocation> = new Schema<INotebookDailyLogRevocation>(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    tenantId: String,
    conversationId: { type: String, required: true },
    state: { type: String, enum: ['pending', 'complete'], required: true, default: 'pending' },
    completedAt: { type: Date, default: null },
  },
  { timestamps: true, strict: 'throw' },
);

schema.index({ user: 1, tenantId: 1, conversationId: 1 }, { unique: true });
schema.index({ state: 1, createdAt: 1 });

export function createNotebookDailyLogRevocationModel(
  mongoose: typeof import('mongoose'),
): Model<INotebookDailyLogRevocation> {
  applyTenantIsolation(schema, 'native');
  return (
    mongoose.models.NotebookDailyLogRevocation ??
    mongoose.model<INotebookDailyLogRevocation>('NotebookDailyLogRevocation', schema)
  );
}

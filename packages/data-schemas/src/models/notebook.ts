import type { Model } from 'mongoose';
import type { INotebook } from '../types/notebook';
import { applyTenantIsolation } from './plugins/tenantIsolation';
import notebookSchema from '../schema/notebook';
export function createNotebookModel(mongoose: typeof import('mongoose')): Model<INotebook> {
  applyTenantIsolation(notebookSchema, 'native');
  return mongoose.models.Notebook || mongoose.model<INotebook>('Notebook', notebookSchema);
}

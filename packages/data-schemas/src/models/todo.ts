import type { Model } from 'mongoose';
import type { ITodoDocument } from '~/types/todo';
import { applyTenantIsolation } from '~/models/plugins/tenantIsolation';
import todoSchema from '~/schema/todo';

export function createTodoModel(mongoose: typeof import('mongoose')): Model<ITodoDocument> {
  applyTenantIsolation(todoSchema);
  return mongoose.models.Todo || mongoose.model<ITodoDocument>('Todo', todoSchema);
}

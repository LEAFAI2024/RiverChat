import { Schema } from 'mongoose';
import { notebookStoredCategoryPathSchema } from 'librechat-data-provider';
import type { INotebook } from '../types/notebook';
const text = { type: String, required: true, validate: (value: string) => value.trim().length > 0 };
const validCategoryPath = (value: string[]): boolean => {
  return notebookStoredCategoryPathSchema.safeParse(value).success;
};
const categoryPath = {
  type: [String],
  default: undefined,
  validate: validCategoryPath,
};
const notebookSchema: Schema<INotebook> = new Schema<INotebook>(
  {
    id: text,
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    tenantId: String,
    kind: { type: String, enum: ['note', 'daily_log'], required: true },
    title: { ...text, maxlength: 256 },
    content: { ...text, maxlength: 50000 },
    source: {
      type: new Schema(
        {
          kind: { type: String, enum: ['manual', 'chat', 'activity'], required: true },
          reference: text,
        },
        { _id: false, strict: 'throw' },
      ),
      required: true,
    },
    archived: { type: Boolean, required: true },
    categoryPath,
    history: [
      {
        title: text,
        content: text,
        archived: { type: Boolean, required: true },
        categoryPath,
        revision: { type: Number, required: true },
        changedAt: { type: Date, required: true },
      },
    ],
  },
  { timestamps: true, optimisticConcurrency: true, strict: 'throw' },
);
notebookSchema.index({ user: 1, id: 1 }, { unique: true });
notebookSchema.index({ user: 1, kind: 1, archived: 1, _id: -1 });
export default notebookSchema;

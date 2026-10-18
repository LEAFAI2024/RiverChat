import { Schema } from 'mongoose';
import {
  notebookDailyProvenanceSchema,
  notebookStoredCategoryPathSchema,
} from 'librechat-data-provider';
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
const dailyLogSourceErrorPath = (source: INotebook['source']): string | undefined => {
  if (source.kind !== 'activity') return 'source.kind';
  let parsed: unknown;
  try {
    parsed = JSON.parse(source.reference);
  } catch {
    return 'source.reference';
  }
  const provenance = notebookDailyProvenanceSchema.safeParse(parsed);
  if (!provenance.success || source.reference !== JSON.stringify(provenance.data)) {
    return 'source.reference';
  }
  return undefined;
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
notebookSchema.pre('validate', function validateDailyLogSource() {
  if (this.kind !== 'daily_log' || !this.source) return;
  const errorPath = dailyLogSourceErrorPath(this.source);
  if (errorPath) {
    this.invalidate(
      errorPath,
      errorPath === 'source.kind'
        ? 'DAILY_LOG_SOURCE_KIND_INVALID'
        : 'DAILY_LOG_PROVENANCE_INVALID',
    );
  }
});
notebookSchema.index({ user: 1, id: 1 }, { unique: true });
notebookSchema.index({ user: 1, kind: 1, archived: 1, _id: -1 });
export default notebookSchema;

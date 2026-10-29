import type { Model } from 'mongoose';
import type { INextcloudFileResourceDocument } from '~/types/nextcloudFileResource';
import nextcloudFileResourceSchema from '~/schema/nextcloudFileResource';

export function createNextcloudFileResourceModel(
  mongoose: typeof import('mongoose'),
): Model<INextcloudFileResourceDocument> {
  return (
    (mongoose.models.NextcloudFileResource as Model<INextcloudFileResourceDocument> | undefined) ??
    mongoose.model<INextcloudFileResourceDocument>(
      'NextcloudFileResource',
      nextcloudFileResourceSchema,
    )
  );
}

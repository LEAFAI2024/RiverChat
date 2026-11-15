import mongoose, { Schema } from 'mongoose';
import { ISession } from '~/types';

const sessionSchema: Schema<ISession> = new Schema({
  refreshTokenHash: {
    type: String,
    required: true,
  },
  expiration: {
    type: Date,
    required: true,
    expires: 0,
  },
  user: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  tenantId: {
    type: String,
    index: true,
  },
  leafSessionHash: {
    type: String,
  },
});

sessionSchema.index({ user: 1, refreshTokenHash: 1 }, { unique: true });
sessionSchema.index(
  { leafSessionHash: 1 },
  { unique: true, partialFilterExpression: { leafSessionHash: { $type: 'string' } } },
);

export default sessionSchema;
